import logging
import re
import os
import secrets

from rest_framework.views import APIView
from rest_framework.permissions import AllowAny, IsAuthenticated
from rest_framework.response import Response
from rest_framework import status
from django.conf import settings
from django.db import transaction
from django.utils import timezone
from datetime import timedelta
import random
from .models import OTPVerification, User, AccountDeletionRequest
from .throttles import OTPRequestThrottle, OTPVerifyThrottle, LoginRateThrottle, PasswordResetRequestThrottle
from rest_framework_simplejwt.tokens import RefreshToken
from django.shortcuts import render, get_object_or_404
from django.utils.decorators import method_decorator
from django.views.decorators.csrf import ensure_csrf_cookie
from dj_rest_auth.views import LoginView, PasswordResetView
from dj_rest_auth.jwt_auth import JWTCookieAuthentication
from rest_framework.authentication import SessionAuthentication

import requests

logger = logging.getLogger('users.otp')


def _normalize_phone_identifier(raw: str) -> str:
    """
    Safely canonicalize phone or email identifiers.

    - For emails (contains '@'): strips whitespace, validates basic RFC structure,
      and returns lowercased email. Does not convert emails into phone numbers.
    - For phone numbers: users.phone.normalize_phone (libphonenumber rules, any
      country): formatting characters and an international "00" prefix are
      accepted, a national trunk "0" is dropped ("+353 087..." -> "+35387..."),
      and a number typed without a country code is read as Indian
      ("9876543210" -> "+919876543210"). Lenient on purpose (possible length,
      not number-range metadata) so no student is locked out of OTP login.
      Returns canonical E.164 with a leading '+' (e.g. '+919999900001').
    - Returns empty string '' for invalid or malformed identifiers so callers can reject safely.
    """
    if not raw:
        return ''
    cleaned = str(raw).strip()
    if not cleaned:
        return ''

    # Email handling: preserve email identity, lowercase
    if '@' in cleaned:
        email_pattern = r'^[a-zA-Z0-9_.+-]+@[a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+$'
        if re.match(email_pattern, cleaned):
            return cleaned.lower()
        return ''

    # Phone handling (letters / scripts / other punctuation are rejected there).
    from .phone import normalize_phone
    return normalize_phone(cleaned)


def _find_phone_account(identifier):
    """
    The account that owns this (normalized) phone number, for OTP login:
      (user, None)    exactly one account -- stored as given, or stored in another
                      format such as "+91 98765 43210" (found, never rewritten);
      (None, None)    no account yet;
      (None, error)   several accounts share the number -- never guess which one.
    """
    from .phone import same_phone_users

    exact = list(User.objects.filter(phone_number=identifier).order_by('id')[:2])
    if len(exact) == 1:
        return exact[0], None
    matches = exact if len(exact) > 1 else same_phone_users(identifier, explicit_only=True)
    if len(matches) == 1:
        return matches[0], None
    if len(matches) > 1:
        logger.warning("OTP login: %d accounts share the phone number ending in %s; not choosing one.",
                       len(matches), identifier[-4:])
        return None, Response(
            {"error": "This mobile number is linked to more than one account. Please contact support."},
            status=status.HTTP_409_CONFLICT,
        )
    return None, None


PARENT_LOGIN_MAX_CHILDREN = 20


def _parent_linked_students(identifier):
    """
    Students whose saved parent number is exactly this (normalized) phone number, so a
    parent can log in to their child's account with their own number. Only ordinary,
    active student accounts -- never staff, teachers, mentors or superusers.
    """
    if not identifier or '@' in identifier:
        return []
    return list(
        User.objects.filter(
            parent_phone=identifier, is_active=True, is_student=True,
            is_staff=False, is_superuser=False, is_teacher=False, is_mentor=False,
        ).order_by('id')[:PARENT_LOGIN_MAX_CHILDREN]
    )


def _account_choice(user, own):
    name = f"{user.first_name} {user.last_name}".strip() or "Student"
    return {"id": user.id, "name": name, "kind": "own" if own else "student"}


def _is_reviewer_request(identifier: str) -> bool:
    """
    Check if reviewer access is enabled and identifier matches the configured reviewer phone number.
    Strictly gated by APP_REVIEW_ENABLED and requires non-empty APP_REVIEW_PHONE_NUMBER and APP_REVIEW_STATIC_OTP.
    """
    if not getattr(settings, 'APP_REVIEW_ENABLED', False):
        return False
    configured_number = getattr(settings, 'APP_REVIEW_PHONE_NUMBER', '')
    static_otp = getattr(settings, 'APP_REVIEW_STATIC_OTP', '')
    if not configured_number or not static_otp:
        return False
    norm_ident = _normalize_phone_identifier(identifier)
    norm_conf = _normalize_phone_identifier(configured_number)
    return bool(norm_ident and norm_ident == norm_conf)


# Phase 3.9: how many OTPs a single identifier may request within the
# cooldown window below -- the per-IP OTPRequestThrottle (users/throttles.py)
# alone doesn't stop an attacker who controls many IPs from spamming one
# victim's phone/email with unlimited OTP requests; this is the
# complementary per-identifier layer.
MAX_OTP_REQUESTS_PER_WINDOW = 5
OTP_REQUEST_WINDOW_MINUTES = 10


def _generate_otp():
    """Cryptographically secure 6-digit OTP. Previously `random.randint`
    (Python's Mersenne Twister PRNG) -- not a CSPRNG, and its output is
    predictable if an attacker ever recovers enough of its internal state.
    secrets.randbelow is Python's own recommended CSPRNG-backed choice for
    exactly this kind of security-sensitive random value."""
    return str(secrets.randbelow(1_000_000)).zfill(6)


class ThrottledLoginView(LoginView):
    authentication_classes = []
    throttle_classes = [LoginRateThrottle]

    def post(self, request, *args, **kwargs):
        raw_ident = (request.data.get('username') or request.data.get('email') or '').strip()
        raw_password = request.data.get('password') or ''
        if not raw_ident or not raw_password:
            return Response(
                {"non_field_errors": ["Must include \"username\" and \"password\"."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        from django.db.models import Q
        from django.contrib.auth.hashers import check_password
        from .serializers import CustomUserDetailsSerializer
        from .adapters import attach_jwt_cookies

        q = Q(username__iexact=raw_ident) | Q(email__iexact=raw_ident) | Q(first_name__iexact=raw_ident)
        digits = re.sub(r'\D', '', raw_ident)
        if len(digits) >= 10:
            q |= Q(phone_number__endswith=digits[-10:])
        if '@' not in raw_ident:
            normalized_phone = _normalize_phone_identifier(raw_ident)
            if normalized_phone:
                q |= Q(phone_number=normalized_phone)

        candidates = list(
            User.objects.filter(q, is_active=True)
            .order_by('-is_superuser', '-is_staff', '-is_mentor', '-is_teacher', 'id')[:5]
        )

        matched_user = None
        for candidate in candidates:
            if candidate.password and check_password(raw_password, candidate.password):
                matched_user = candidate
                break

        if not matched_user:
            return Response(
                {"non_field_errors": ["Unable to log in with provided credentials."]},
                status=status.HTTP_400_BAD_REQUEST,
            )

        refresh = RefreshToken.for_user(matched_user)
        access_str = str(refresh.access_token)
        refresh_str = str(refresh)

        response = Response(
            {
                "access": access_str,
                "refresh": refresh_str,
                "user": CustomUserDetailsSerializer(matched_user, context={'request': request}).data,
            },
            status=status.HTTP_200_OK,
        )
        return attach_jwt_cookies(response, matched_user, refresh=refresh)


class ThrottledPasswordResetView(PasswordResetView):
    """
    General API rate limiting gap fix. The one and only change from
    dj-rest-auth's stock PasswordResetView (core/urls.py routes
    api/auth/password/reset/ to THIS class instead, overriding
    dj_rest_auth.urls' own 'password/reset/' pattern -- same override
    technique as ThrottledLoginView above) is the added throttle_classes
    below -- everything else (email lookup, token generation, email
    send) is entirely inherited, unchanged. This request-a-reset-email
    step previously had no EFFECTIVE rate limiting at all: dj-rest-auth's
    own throttle_scope = 'dj_rest_auth' attribute requires
    ScopedRateThrottle to be in DEFAULT_THROTTLE_CLASSES, which it never
    was in this project. PasswordResetRequestThrottle (users/throttles.py)
    is the exact same per-IP pattern as OTPRequestThrottle, scoped via
    REST_FRAMEWORK['DEFAULT_THROTTLE_RATES']['password_reset']
    (core/settings.py) -- never a hardcoded rate here.
    """
    throttle_classes = [PasswordResetRequestThrottle]


def _dispatch_otp(identifier: str, otp: str):
    """
    Deliver OTP via email or WhatsApp Interakt.
    Returns (success: bool, error_response: Response | None).
    """
    if '@' in identifier:
        from .email_utils import OTPEmailDeliveryError, send_otp_email
        try:
            if (settings.DEBUG or getattr(settings, 'IS_STAGING', False)) and not (settings.AWS_ACCESS_KEY_ID and settings.AWS_SECRET_ACCESS_KEY):
                logger.info("DEBUG/STAGING mode, no AWS credentials configured -- OTP for %s: %s", identifier, otp)
            else:
                send_otp_email(identifier, otp)
        except OTPEmailDeliveryError as e:
            logger.error("Failed to send OTP email to %s: %s", identifier, e)
            return False, Response(
                {"error": "Failed to send OTP email. Please try again shortly."},
                status=status.HTTP_502_BAD_GATEWAY
            )
    else:
        # --- INTERAKT WHATSAPP INTEGRATION ---
        if getattr(settings, 'IS_STAGING', False) and not (os.environ.get('ENABLE_STAGING_WHATSAPP', 'False').lower() in ('true', '1', 'yes')):
            logger.info("STAGING MODE: Suppressing actual Interakt WhatsApp send -- OTP for %s: %s", identifier, otp)
            return True, None

        if settings.DEBUG and not getattr(settings, 'INTERAKT_SECRET_KEY', ''):
            logger.info("DEBUG MODE: Local dev OTP for %s: %s", identifier, otp)
            print(f"\n=========================================\n[LOCAL DEV OTP] Phone: {identifier} | OTP: {otp}\n=========================================\n")
            return True, None

        INTERAKT_SECRET_KEY = settings.INTERAKT_SECRET_KEY
        TEMPLATE_NAME = settings.INTERAKT_TEMPLATE_NAME

        headers = {
            "Authorization": f"Basic {INTERAKT_SECRET_KEY}",
            "Content-Type": "application/json"
        }

        # India: "fullPhoneNumber" without '+' (unchanged). Other countries:
        # countryCode + phoneNumber, Interakt's documented form (users/phone.py).
        from .phone import interakt_recipient
        payload = {
            **interakt_recipient(identifier),
            "type": "Template",
            "template": {
                "name": TEMPLATE_NAME,
                "languageCode": "en",
                "bodyValues": [otp],
                "buttonValues": {"0": [otp]}
            }
        }

        try:
            response = requests.post("https://api.interakt.ai/v1/public/message/", json=payload, headers=headers, timeout=10)
            logger.info("Interakt WhatsApp OTP send status=%s for identifier ending in %s", response.status_code, identifier[-4:])
        except requests.RequestException as e:
            logger.error("Interakt WhatsApp OTP send failed: %s", e, exc_info=True)
            return False, Response(
                {"error": "Failed to send OTP via WhatsApp. Please try again shortly."},
                status=status.HTTP_502_BAD_GATEWAY
            )
        rejected, reason = _interakt_rejected(response)
        if rejected:
            # Previously ignored: the app said "OTP sent" although nothing was sent
            # (e.g. a country the WhatsApp account cannot message).
            from .phone import phone_region
            logger.error(
                "Interakt rejected the WhatsApp OTP (status=%s, region=%s, number ending in %s): %s",
                response.status_code, phone_region(identifier) or "?", identifier[-4:], reason,
            )
            return False, Response(
                {"error": "We could not send the OTP to this WhatsApp number. Please check the number "
                          "and country code, or log in with your email instead."},
                status=status.HTTP_502_BAD_GATEWAY
            )

    return True, None


def _interakt_rejected(response):
    """(True, reason) when Interakt did not accept the message; never includes the OTP."""
    if response.status_code >= 400:
        body = ""
        try:
            data = response.json()
            body = str(data.get("message") or data.get("error") or "")[:200] if isinstance(data, dict) else ""
        except ValueError:
            body = (getattr(response, "text", "") or "")[:200]
        return True, body or f"HTTP {response.status_code}"
    try:
        data = response.json()
    except ValueError:
        return False, ""
    if isinstance(data, dict) and data.get("result") is False:
        return True, str(data.get("message") or "result=false")[:200]
    return False, ""


class SendOTPView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [OTPRequestThrottle]

    def post(self, request):
        raw_identifier = request.data.get('identifier')
        if not raw_identifier:
            return Response({"error": "Email or Mobile Number is required"}, status=status.HTTP_400_BAD_REQUEST)

        identifier = _normalize_phone_identifier(raw_identifier)
        if not identifier:
            return Response(
                {"error": "A valid mobile number with country code or email is required"},
                status=status.HTTP_400_BAD_REQUEST,
            )

        # Phase 3.9: per-identifier cooldown, independent of the per-IP
        # throttle above -- see MAX_OTP_REQUESTS_PER_WINDOW's own comment.
        window_start = timezone.now() - timedelta(minutes=OTP_REQUEST_WINDOW_MINUTES)
        recent_count = OTPVerification.objects.filter(
            identifier=identifier,
            purpose=OTPVerification.Purpose.LOGIN,
            created_at__gte=window_start
        ).count()
        if recent_count >= MAX_OTP_REQUESTS_PER_WINDOW:
            logger.warning("OTP request rate limit hit for identifier ending in %s", str(identifier)[-6:])
            return Response(
                {"error": "Too many OTP requests for this identifier. Please wait a few minutes and try again."},
                status=status.HTTP_429_TOO_MANY_REQUESTS,
            )

        if _is_reviewer_request(identifier):
            # Apple App Store reviewer path (Stage 2D Step 1):
            # Bypass external WhatsApp/email dispatch only when reviewer access is explicitly
            # enabled and identifier matches the server-configured review phone number.
            # Stores the configured static OTP in the standard OTPVerification table, where
            # the standard 5-minute expiry and attempt limits apply identically.
            # Never logs or returns the OTP value.
            otp = settings.APP_REVIEW_STATIC_OTP
            logger.warning(
                "App Reviewer login OTP requested for configured review account (IP: %s)",
                request.META.get('REMOTE_ADDR')
            )
        else:
            otp = _generate_otp()
            success, err_resp = _dispatch_otp(identifier, otp)
            if not success:
                return err_resp

        OTPVerification.objects.create(
            identifier=identifier,
            otp=otp,
            purpose=OTPVerification.Purpose.LOGIN
        )
        resp_data = {"message": "OTP sent successfully"}
        if settings.DEBUG:
            resp_data["dev_otp"] = otp
        return Response(resp_data)


class VerifyOTPView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]
    throttle_classes = [OTPVerifyThrottle]

    def post(self, request):
        raw_identifier = request.data.get('identifier')
        otp = request.data.get('otp')

        if not raw_identifier or not otp:
            return Response({"error": "Identifier and OTP required"}, status=status.HTTP_400_BAD_REQUEST)

        identifier = _normalize_phone_identifier(raw_identifier)
        if not identifier:
            return Response({"error": "Invalid or expired OTP"}, status=status.HTTP_400_BAD_REQUEST)

        # Phase 3.9: the hardcoded "+919999999999"/"123456" bypass that
        # used to live here has been REMOVED entirely -- see SendOTPView's
        # own comment above.
        with transaction.atomic():
            # Check if OTP is valid, purpose matches LOGIN, and not expired (5 minutes). Locked so
            # two simultaneous verify attempts against the same record
            # can't both read attempts=4 and both proceed past the check
            # below.
            time_threshold = timezone.now() - timedelta(minutes=5)
            otp_record = (
                OTPVerification.objects.select_for_update()
                .filter(
                    identifier=identifier,
                    purpose=OTPVerification.Purpose.LOGIN,
                    is_verified=False,
                    created_at__gte=time_threshold
                )
                .order_by('-created_at')
                .first()
            )

            if not otp_record or otp_record.attempts >= OTPVerification.MAX_VERIFY_ATTEMPTS:
                return Response({"error": "Invalid or expired OTP"}, status=status.HTTP_400_BAD_REQUEST)

            if otp_record.otp != otp:
                otp_record.attempts += 1
                otp_record.save(update_fields=['attempts'])
                return Response({"error": "Invalid or expired OTP"}, status=status.HTTP_400_BAD_REQUEST)

            # Which accounts this number opens: its own account (if any) plus every
            # student who saved it as their parent's number.
            own, conflict, choices = None, None, []
            if '@' not in identifier:
                own, conflict = _find_phone_account(identifier)
                if conflict is None:
                    children = [c for c in _parent_linked_students(identifier) if own is None or c.pk != own.pk]
                    if children:
                        choices = ([own] if own is not None else []) + children

            chosen = None
            if len(choices) == 1:
                chosen = choices[0]  # a parent with one child and no account of their own
            elif len(choices) > 1:
                account_id = request.data.get('account_id')
                if account_id not in (None, ''):
                    chosen = next((c for c in choices if str(c.pk) == str(account_id)), None)
                    if chosen is None:
                        return Response({"error": "That account is not linked to this number."},
                                        status=status.HTTP_400_BAD_REQUEST)
                elif request.data.get('can_choose_account'):
                    # The OTP stays unused: the app sends it again with the chosen account_id.
                    return Response({
                        "choose_account": True,
                        "accounts": [_account_choice(c, own is not None and c.pk == own.pk) for c in choices],
                    })
                elif own is not None:
                    chosen = own  # older app versions: the number's own account, as before
                else:
                    return Response(
                        {"error": "This number is the parent number of more than one student. "
                                  "Please update the Natya app to choose an account, or log in with the student's own number."},
                        status=status.HTTP_409_CONFLICT,
                    )

            otp_record.is_verified = True
            otp_record.save(update_fields=['is_verified'])

        # Get or create user
        if '@' in identifier:
            user, created = User.objects.get_or_create(email=identifier, defaults={'username': identifier.split('@')[0] + str(random.randint(1000, 9999))})
        else:
            if conflict is not None:
                return conflict
            created = False
            user = chosen or own
            if chosen is not None and chosen is not own:
                logger.info("OTP login with a parent number ending in %s into student %s", identifier[-4:], chosen.pk)
            if user is None:
                user, created = User.objects.get_or_create(phone_number=identifier, defaults={'username': identifier})
            
        # Generate JWT Tokens
        refresh = RefreshToken.for_user(user)
        
        response = Response({
            "message": "Login successful",
            "user_id": user.id,
            "created": created,
            "is_onboarded": user.is_profile_complete,
            "account_name": f"{user.first_name} {user.last_name}".strip(),
            "tokens": {
                "access": str(refresh.access_token),
                "refresh": str(refresh)
            }
        })
        
        # Set JWT Cookies for dj-rest-auth
        from django.conf import settings
        access_cookie_key = getattr(settings, 'REST_AUTH', {}).get('JWT_AUTH_COOKIE', 'natya-auth')
        refresh_cookie_key = getattr(settings, 'REST_AUTH', {}).get('JWT_AUTH_REFRESH_COOKIE', 'natya-refresh')
        
        # Use COOKIE_DOMAIN (None on localhost, '.natyaarts.com' in prod) --
        # NOT SESSION_COOKIE_DOMAIN directly. A cookie's Domain attribute has
        # to match the request host or a parent of it, so hardcoding the
        # production domain here made the browser silently drop this cookie
        # on localhost: the API call looked successful but the user was
        # never actually logged in.
        cookie_domain = getattr(settings, 'COOKIE_DOMAIN', None)
        response.set_cookie(
            access_cookie_key,
            str(refresh.access_token),
            httponly=True,
            samesite='None',
            secure=True,
            domain=cookie_domain
        )
        response.set_cookie(
            refresh_cookie_key,
            str(refresh),
            httponly=True,
            samesite='None',
            secure=True,
            domain=cookie_domain
        )
        
        return response


# ---------------------------------------------------------------------------
# Internal-testing account impersonation.
#
# A superuser can open a session AS a chosen non-admin user (e.g. a student),
# to see the site exactly as they do. This never touches the OTP/login path
# real users go through: it issues the target's own normal JWT cookies, stamped
# with an `impersonator_id` claim so the admin session can be handed back.
# While impersonating, the session has the target's privileges only -- no admin
# rights. The whole feature is gated by settings.IMPERSONATION_ENABLED (off by
# default), and a superuser can never impersonate another staff/superuser.
# ---------------------------------------------------------------------------

def _login_cookie_keys():
    rest_auth = getattr(settings, 'REST_AUTH', {})
    return (
        rest_auth.get('JWT_AUTH_COOKIE', 'natya-auth'),
        rest_auth.get('JWT_AUTH_REFRESH_COOKIE', 'natya-refresh'),
    )


def _set_login_cookies(response, refresh):
    """Set the same JWT access/refresh cookies the normal OTP login sets."""
    access_key, refresh_key = _login_cookie_keys()
    cookie_domain = getattr(settings, 'COOKIE_DOMAIN', None)
    response.set_cookie(access_key, str(refresh.access_token), httponly=True, samesite='None', secure=True, domain=cookie_domain)
    response.set_cookie(refresh_key, str(refresh), httponly=True, samesite='None', secure=True, domain=cookie_domain)


def _display_name(user):
    return (f"{user.first_name} {user.last_name}".strip() or user.username)


def _impersonator_id_from_request(request):
    """The impersonator's user id stamped in the caller's JWT, when this is an impersonated session (else None)."""
    payload = getattr(getattr(request, 'auth', None), 'payload', None)
    if isinstance(payload, dict):
        value = payload.get('impersonator_id')
        try:
            return int(value) if value is not None else None
        except (TypeError, ValueError):
            return None
    return None


class ImpersonateView(APIView):
    """
    POST /api/users/impersonate/  (body: {"user_id": <id>})

    Superuser-only, and only when settings.IMPERSONATION_ENABLED is on. Starts
    a session as the given non-admin, active user by issuing that user's normal
    JWT cookies with an `impersonator_id` claim. Refuses to target any staff or
    superuser account, or the caller's own. Every start is written to
    AdminAuditLog.
    """
    authentication_classes = [JWTCookieAuthentication, SessionAuthentication]
    permission_classes = [IsAuthenticated]

    def post(self, request):
        if not getattr(settings, 'IMPERSONATION_ENABLED', False):
            return Response({"error": "Account impersonation is not enabled."}, status=status.HTTP_403_FORBIDDEN)
        if not request.user.is_superuser:
            return Response({"error": "Only a superuser can view as another user."}, status=status.HTTP_403_FORBIDDEN)
        if _impersonator_id_from_request(request) is not None:
            return Response({"error": "You are already viewing as another user. Exit first."}, status=status.HTTP_400_BAD_REQUEST)

        try:
            target_id = int(request.data.get('user_id'))
        except (TypeError, ValueError):
            return Response({"error": "A user_id is required."}, status=status.HTTP_400_BAD_REQUEST)

        if target_id == request.user.id:
            return Response({"error": "That is your own account."}, status=status.HTTP_400_BAD_REQUEST)

        target = User.objects.filter(id=target_id, is_active=True).first()
        if target is None:
            return Response({"error": "No such active user."}, status=status.HTTP_404_NOT_FOUND)
        if target.is_staff or target.is_superuser:
            return Response({"error": "You can only view as a non-admin account."}, status=status.HTTP_403_FORBIDDEN)

        from .models import AdminAuditLog
        AdminAuditLog.record(
            actor=request.user, action='IMPERSONATION_START', target_type='User', target_id=target.id,
            description=f"{request.user.username} started viewing as {target.username} (internal testing).",
            metadata={"impersonator_id": request.user.id, "target_id": target.id},
        )

        refresh = RefreshToken.for_user(target)
        refresh['impersonator_id'] = request.user.id
        response = Response({"message": "ok", "user_id": target.id, "name": _display_name(target)})
        _set_login_cookies(response, refresh)
        return response


class StopImpersonationView(APIView):
    """
    POST /api/users/impersonate/stop/

    Ends an impersonated session and restores the original superuser's session.
    Reads the `impersonator_id` claim from the caller's JWT; if that admin is
    gone or no longer a superuser, the session is simply ended instead.
    """
    authentication_classes = [JWTCookieAuthentication, SessionAuthentication]
    permission_classes = [IsAuthenticated]

    def post(self, request):
        impersonator_id = _impersonator_id_from_request(request)
        if impersonator_id is None:
            return Response({"error": "You are not viewing as another user."}, status=status.HTTP_400_BAD_REQUEST)

        admin = User.objects.filter(id=impersonator_id, is_active=True, is_superuser=True).first()
        if admin is None:
            access_key, refresh_key = _login_cookie_keys()
            cookie_domain = getattr(settings, 'COOKIE_DOMAIN', None)
            response = Response({"message": "ended"})
            response.delete_cookie(access_key, domain=cookie_domain)
            response.delete_cookie(refresh_key, domain=cookie_domain)
            return response

        from .models import AdminAuditLog
        AdminAuditLog.record(
            actor=admin, action='IMPERSONATION_STOP', target_type='User', target_id=request.user.id,
            description=f"{admin.username} stopped viewing as {request.user.username}.",
            metadata={"impersonator_id": admin.id, "target_id": request.user.id},
        )
        refresh = RefreshToken.for_user(admin)
        response = Response({"message": "restored", "user_id": admin.id})
        _set_login_cookies(response, refresh)
        return response


class IssueTestLoginCodeView(APIView):
    """
    POST /api/users/testing-login-code/  (body: {"user_id": <id>})

    Superuser-only, and only when settings.TEST_LOGIN_CODES_ENABLED is on.
    Issues a fresh, random, single-use login OTP for the given non-admin,
    active user and returns it to the requesting superuser, so an internal
    tester can sign into the MOBILE APP as that user through the normal OTP
    screen (the impersonation views above are web-cookie only and never reach
    the app). The code is a standard CSPRNG OTP stored in OTPVerification with
    the usual 5-minute expiry and attempt limits -- never predictable, never
    derived from the phone number, never texted to the user. Refuses to target
    any staff/superuser account or the caller's own. Every issue is written to
    AdminAuditLog (never the code itself). Real users' OTP login is unchanged.
    """
    authentication_classes = [JWTCookieAuthentication, SessionAuthentication]
    permission_classes = [IsAuthenticated]

    def post(self, request):
        if not getattr(settings, 'TEST_LOGIN_CODES_ENABLED', False):
            return Response({"error": "App login codes are not enabled."}, status=status.HTTP_403_FORBIDDEN)
        if not request.user.is_superuser:
            return Response({"error": "Only a superuser can issue an app login code."}, status=status.HTTP_403_FORBIDDEN)

        try:
            target_id = int(request.data.get('user_id'))
        except (TypeError, ValueError):
            return Response({"error": "A user_id is required."}, status=status.HTTP_400_BAD_REQUEST)

        if target_id == request.user.id:
            return Response({"error": "That is your own account."}, status=status.HTTP_400_BAD_REQUEST)

        target = User.objects.filter(id=target_id, is_active=True).first()
        if target is None:
            return Response({"error": "No such active user."}, status=status.HTTP_404_NOT_FOUND)
        if target.is_staff or target.is_superuser:
            return Response({"error": "You can only issue a code for a non-admin account."}, status=status.HTTP_403_FORBIDDEN)

        # Store the code under the SAME normalized identifier the app sends at
        # verify time, so the tester enters the user's own number + this code.
        login_id = _normalize_phone_identifier(target.phone_number or target.email or '')
        if not login_id:
            return Response(
                {"error": "This account has no mobile number or email to log in with."},
                status=status.HTTP_400_BAD_REQUEST,
            )

        otp = _generate_otp()
        OTPVerification.objects.create(
            identifier=login_id,
            otp=otp,
            purpose=OTPVerification.Purpose.LOGIN,
        )

        from .models import AdminAuditLog
        AdminAuditLog.record(
            actor=request.user, action='TEST_LOGIN_CODE_ISSUED', target_type='User', target_id=target.id,
            description=f"{request.user.username} issued an app login code for {target.username} (internal testing).",
            metadata={"target_id": target.id},
        )
        # Never log the code value.
        logger.warning(
            "Internal-testing app login code issued by superuser %s for user %s",
            request.user.id, target.id,
        )

        return Response({
            "message": "ok",
            "user_id": target.id,
            "name": _display_name(target),
            "login_id": login_id,
            "code": otp,
            "expires_in_seconds": 300,
        })


class RequestAccountDeletionOTPView(APIView):
    """
    Stage 2D Step 2B: Initiates re-authentication for account deletion by dispatching
    a purpose-bound ACCOUNT_DELETION OTP.
    - Requires authenticated user.
    - Throttled per IP via OTPRequestThrottle.
    - Cooldown enforced per identifier.
    - Resolves and verifies identifier against request.user.
    - Never returns or logs the OTP value.
    """
    permission_classes = [IsAuthenticated]
    throttle_classes = [OTPRequestThrottle]

    def post(self, request):
        user = request.user

        # Prevent duplicate OTP generation if user's request is already in processing
        if AccountDeletionRequest.objects.filter(
            user=user,
            status=AccountDeletionRequest.Status.PROCESSING
        ).exists():
            return Response(
                {"error": "Account deletion is already being processed."},
                status=status.HTTP_409_CONFLICT
            )

        raw_identifier = request.data.get('identifier')
        user_phone = _normalize_phone_identifier(user.phone_number) if user.phone_number else ''
        user_email = user.email.strip().lower() if user.email else ''

        if raw_identifier:
            identifier = _normalize_phone_identifier(raw_identifier)
            if not identifier:
                return Response(
                    {"error": "A valid mobile number with country code or email is required"},
                    status=status.HTTP_400_BAD_REQUEST
                )
            if identifier != user_phone and identifier != user_email:
                return Response(
                    {"error": "Provided identifier does not match your account."},
                    status=status.HTTP_400_BAD_REQUEST
                )
        else:
            if user_phone:
                identifier = user_phone
            elif user_email:
                identifier = user_email
            else:
                return Response(
                    {"error": "No verified phone number or email found on your account to send OTP."},
                    status=status.HTTP_400_BAD_REQUEST
                )

        # Per-identifier cooldown check for ACCOUNT_DELETION OTPs
        window_start = timezone.now() - timedelta(minutes=OTP_REQUEST_WINDOW_MINUTES)
        recent_count = OTPVerification.objects.filter(
            identifier=identifier,
            purpose=OTPVerification.Purpose.ACCOUNT_DELETION,
            created_at__gte=window_start
        ).count()
        if recent_count >= MAX_OTP_REQUESTS_PER_WINDOW:
            logger.warning("Account deletion OTP rate limit hit for identifier ending in %s", str(identifier)[-6:])
            return Response(
                {"error": "Too many OTP requests for this identifier. Please wait a few minutes and try again."},
                status=status.HTTP_429_TOO_MANY_REQUESTS
            )

        if _is_reviewer_request(identifier) and user_phone and identifier == user_phone:
            # Apple App Store reviewer path:
            # Bypass external WhatsApp/email dispatch ONLY when reviewer access is
            # explicitly enabled, the authenticated user owns the configured review
            # phone number, and the deletion OTP target matches that review number.
            # Standard 5-minute expiry, attempt lockout, single-use enforcement,
            # and rate limits apply identically. Never logs or returns the OTP value.
            otp = settings.APP_REVIEW_STATIC_OTP
            logger.warning(
                "App Reviewer account deletion OTP requested for configured review account (IP: %s)",
                request.META.get('REMOTE_ADDR')
            )
        else:
            otp = _generate_otp()
            success, err_resp = _dispatch_otp(identifier, otp)
            if not success:
                return err_resp

        OTPVerification.objects.create(
            identifier=identifier,
            otp=otp,
            purpose=OTPVerification.Purpose.ACCOUNT_DELETION
        )
        return Response({"message": "Account deletion OTP sent successfully"})


class VerifyAccountDeletionOTPView(APIView):
    """
    Stage 2D Step 2B: Verifies an ACCOUNT_DELETION OTP and executes the account deletion lifecycle.
    - Requires authenticated user.
    - Throttled per IP via OTPVerifyThrottle.
    - Requires 5-minute expiry, max attempts (5) lockout, single-use enforcement.
    - Rejects LOGIN OTPs.
    - Executes AccountDeletionService (immediate access cutoff, JWT blacklisting, PII anonymization).
    """
    permission_classes = [IsAuthenticated]
    throttle_classes = [OTPVerifyThrottle]

    def post(self, request):
        user = request.user
        otp = request.data.get('otp')
        reason = request.data.get('reason', '')

        if not otp:
            return Response({"error": "OTP is required"}, status=status.HTTP_400_BAD_REQUEST)

        raw_identifier = request.data.get('identifier')
        user_phone = _normalize_phone_identifier(user.phone_number) if user.phone_number else ''
        user_email = user.email.strip().lower() if user.email else ''

        if raw_identifier:
            identifier = _normalize_phone_identifier(raw_identifier)
            if not identifier:
                return Response({"error": "Invalid or expired OTP"}, status=status.HTTP_400_BAD_REQUEST)
            if identifier != user_phone and identifier != user_email:
                return Response(
                    {"error": "Provided identifier does not match your account."},
                    status=status.HTTP_400_BAD_REQUEST
                )
        else:
            if user_phone:
                identifier = user_phone
            elif user_email:
                identifier = user_email
            else:
                return Response({"error": "Invalid or expired OTP"}, status=status.HTTP_400_BAD_REQUEST)

        with transaction.atomic():
            time_threshold = timezone.now() - timedelta(minutes=5)
            otp_record = (
                OTPVerification.objects.select_for_update()
                .filter(
                    identifier=identifier,
                    purpose=OTPVerification.Purpose.ACCOUNT_DELETION,
                    is_verified=False,
                    created_at__gte=time_threshold
                )
                .order_by('-created_at')
                .first()
            )

            if not otp_record or otp_record.attempts >= OTPVerification.MAX_VERIFY_ATTEMPTS:
                return Response({"error": "Invalid or expired OTP"}, status=status.HTTP_400_BAD_REQUEST)

            if otp_record.otp != otp:
                otp_record.attempts += 1
                otp_record.save(update_fields=['attempts'])
                return Response({"error": "Invalid or expired OTP"}, status=status.HTTP_400_BAD_REQUEST)

            otp_record.is_verified = True
            otp_record.save(update_fields=['is_verified'])

            # Idempotent creation/retrieval of AccountDeletionRequest
            active_request = (
                AccountDeletionRequest.objects.select_for_update()
                .filter(user=user)
                .exclude(status__in=AccountDeletionRequest.TERMINAL_STATUSES)
                .first()
            )

            if active_request:
                if reason and not active_request.reason:
                    active_request.reason = str(reason).strip()
                active_request.confirmed_at = timezone.now()
                active_request.save(update_fields=['confirmed_at', 'reason', 'updated_at'])
                deletion_request = active_request
                created = False
            else:
                deletion_request = AccountDeletionRequest.objects.create(
                    user=user,
                    status=AccountDeletionRequest.Status.PENDING,
                    reason=str(reason).strip() if reason else "",
                    confirmed_at=timezone.now(),
                )
                created = True

        # Stage 2D Step 2B, Phase 2: Execute account deletion lifecycle
        from users.services.deletion import AccountDeletionService
        deletion_request = AccountDeletionService.execute_deletion(deletion_request.id)

        return Response({
            "message": "Account deletion completed successfully",
            "request_id": deletion_request.id,
            "status": deletion_request.status,
            "confirmed_at": deletion_request.confirmed_at,
            "completed_at": deletion_request.completed_at,
            "created": created,
        }, status=status.HTTP_200_OK if not created else status.HTTP_201_CREATED)


class AccountDeletionStatusView(APIView):
    """
    Stage 2D Step 2B: Check the status of the authenticated user's deletion request.
    """
    permission_classes = [IsAuthenticated]

    def get(self, request):
        active_request = (
            AccountDeletionRequest.objects.filter(user=request.user)
            .exclude(status__in=AccountDeletionRequest.TERMINAL_STATUSES)
            .first()
        )

        if active_request:
            return Response({
                "has_active_request": True,
                "request": {
                    "id": active_request.id,
                    "status": active_request.status,
                    "reason": active_request.reason,
                    "confirmed_at": active_request.confirmed_at,
                    "created_at": active_request.created_at,
                    "updated_at": active_request.updated_at,
                }
            })

        latest_request = AccountDeletionRequest.objects.filter(user=request.user).first()
        if latest_request:
            return Response({
                "has_active_request": False,
                "latest_request": {
                    "id": latest_request.id,
                    "status": latest_request.status,
                    "error_message": latest_request.error_message,
                    "completed_at": latest_request.completed_at,
                    "created_at": latest_request.created_at,
                    "updated_at": latest_request.updated_at,
                }
            })

        return Response({
            "has_active_request": False,
            "latest_request": None,
        })


class CancelAccountDeletionRequestView(APIView):
    """
    Stage 2D Step 2B: Cancel an existing PENDING account deletion request.
    """
    permission_classes = [IsAuthenticated]

    def post(self, request):
        with transaction.atomic():
            active_request = (
                AccountDeletionRequest.objects.select_for_update()
                .filter(user=request.user, status=AccountDeletionRequest.Status.PENDING)
                .first()
            )

            if not active_request:
                # Check if there is already a processing or completed request
                in_flight_or_done = (
                    AccountDeletionRequest.objects.filter(user=request.user)
                    .filter(status__in=[AccountDeletionRequest.Status.PROCESSING, AccountDeletionRequest.Status.COMPLETED])
                    .exists()
                )
                if in_flight_or_done:
                    return Response(
                        {"error": "Cannot cancel an account deletion request that is already processing or completed."},
                        status=status.HTTP_400_BAD_REQUEST
                    )
                return Response(
                    {"error": "No pending deletion request found to cancel."},
                    status=status.HTTP_404_NOT_FOUND
                )

            active_request.status = AccountDeletionRequest.Status.CANCELLED
            active_request.save(update_fields=['status', 'updated_at'])

        return Response({
            "message": "Account deletion request cancelled successfully.",
            "request_id": active_request.id,
            "status": active_request.status,
        })


from rest_framework import status, viewsets, permissions
from rest_framework.decorators import action
from .serializers import AdminUserSerializer
from .permissions import IsSuperAdminOrAdmin

from rest_framework.pagination import PageNumberPagination

from courses.services.course_pause import admin_pause_state as _course_pause_state  # noqa: E402


def _notify_course_access(pause, resumed):
    """In-app + WhatsApp to the student; a notification problem never fails the admin's switch."""
    try:
        from notifications.services import CourseAccessNotificationService
        CourseAccessNotificationService.notify(pause, resumed=resumed)
    except Exception:
        logging.getLogger(__name__).exception("Course access notice failed for pause #%s", pause.id)



class AdminUserPagination(PageNumberPagination):
    page_size = 50
    page_size_query_param = 'page_size'
    max_page_size = 100

class AdminUserViewSet(viewsets.ModelViewSet):
    queryset = User.objects.all().order_by('-date_joined')
    serializer_class = AdminUserSerializer
    permission_classes = [IsSuperAdminOrAdmin]
    pagination_class = AdminUserPagination

    def get_queryset(self):
        qs = User.objects.all().order_by('-date_joined')
        params = self.request.query_params

        role = params.get('role')
        if role == 'students':
            qs = qs.filter(is_student=True, is_teacher=False, is_mentor=False)
        elif role == 'teachers':
            qs = qs.filter(is_teacher=True)
        elif role == 'mentors':
            qs = qs.filter(is_mentor=True)

        status_param = params.get('status')
        if status_param == 'active':
            qs = qs.filter(is_active=True)
        elif status_param == 'inactive':
            qs = qs.filter(is_active=False)

        track_param = params.get('student_type') or params.get('track')
        if track_param in ('CAREER_ACADEMY', 'REGULAR'):
            qs = qs.filter(student_type=track_param)

        search = params.get('search') or params.get('q')
        if search:
            search = search.strip()
            from django.db.models import Q, Value
            from django.db.models.functions import Concat
            match = (
                Q(username__icontains=search) |
                Q(first_name__icontains=search) |
                Q(last_name__icontains=search) |
                Q(full_name_search__icontains=search) |
                Q(email__icontains=search) |
                Q(phone_number__icontains=search) |
                Q(state__icontains=search) |
                Q(district__icontains=search)
            )
            # Phone numbers are stored as "+919778230233"; also find them when typed
            # with spaces, dashes, "+91" or a leading 0 ("97782 30233", "09778230233").
            digits = re.sub(r'\D', '', search)
            if len(digits) >= 4 and len(digits) * 2 >= len(re.sub(r'\s', '', search)):
                local = digits.lstrip('0') or digits
                match |= Q(phone_number__icontains=digits) | Q(phone_number__icontains=local[-10:])
            qs = qs.annotate(
                full_name_search=Concat('first_name', Value(' '), 'last_name')
            ).filter(match)

        return qs

    def _compute_batch_course_counts(self, user_ids):
        if not user_ids:
            return {}
        from collections import defaultdict
        from orders.models import Purchase
        from courses.models import Enrollment, LiveBatchStudent, CourseInstructor

        counts = defaultdict(set)
        for uid, cid in Purchase.objects.filter(user_id__in=user_ids, status='SUCCESS').values_list('user_id', 'course_id'):
            if cid: counts[uid].add(cid)
        for uid, cid in Enrollment.objects.filter(user_id__in=user_ids).values_list('user_id', 'course_id'):
            if cid: counts[uid].add(cid)
        for uid, cid in LiveBatchStudent.objects.filter(student_id__in=user_ids).values_list('student_id', 'batch__course_id'):
            if cid: counts[uid].add(cid)
        for uid, cid in CourseInstructor.objects.filter(user_id__in=user_ids).values_list('user_id', 'course_id'):
            if cid: counts[uid].add(cid)

        # Every listed user gets an entry -- also those with no courses (most
        # mentors and new students). Left out, the serializer fell back to four
        # queries per such user, which made the mentor list slow.
        return {uid: len(counts.get(uid, ())) for uid in user_ids}

    def list(self, request, *args, **kwargs):
        queryset = self.filter_queryset(self.get_queryset())

        page = self.paginate_queryset(queryset)
        if page is not None:
            user_ids = [u.id for u in page]
            user_course_counts = self._compute_batch_course_counts(user_ids)
            context = dict(self.get_serializer_context(), user_course_counts=user_course_counts)
            serializer = self.get_serializer(page, many=True, context=context)
            return self.get_paginated_response(serializer.data)

        user_ids = [u.id for u in queryset]
        user_course_counts = self._compute_batch_course_counts(user_ids)
        context = dict(self.get_serializer_context(), user_course_counts=user_course_counts)
        serializer = self.get_serializer(queryset, many=True, context=context)
        return Response(serializer.data)

    @action(detail=True, methods=['get'])
    def courses(self, request, pk=None):
        user = self.get_object()
        from orders.models import Purchase
        from courses.models import Enrollment, LiveBatchStudent, CourseInstructor
        
        data = []
        purchases = Purchase.objects.filter(user=user, status='SUCCESS').select_related('course')
        for p in purchases:
            if p.course:
                data.append({
                    "id": f"p_{p.id}",
                    "course_id": p.course.id,
                    "title": p.course.title,
                    "thumbnail": request.build_absolute_uri(p.course.thumbnail.url) if p.course.thumbnail else None,
                    "assigned_at": p.created_at,
                    "role": "Purchased"
                })

        enrollments = Enrollment.objects.filter(user=user).select_related('course')
        for e in enrollments:
            if e.course:
                data.append({
                    "id": f"e_{e.id}",
                    "course_id": e.course.id,
                    "title": e.course.title,
                    "thumbnail": request.build_absolute_uri(e.course.thumbnail.url) if e.course.thumbnail else None,
                    "assigned_at": e.enrolled_at,
                    "role": "Enrolled"
                })

        batch_students = LiveBatchStudent.objects.filter(student=user).select_related('batch__course')
        for lbs in batch_students:
            if lbs.batch and lbs.batch.course:
                c = lbs.batch.course
                data.append({
                    "id": f"lbs_{lbs.id}",
                    "course_id": c.id,
                    "title": c.title,
                    "thumbnail": request.build_absolute_uri(c.thumbnail.url) if c.thumbnail else None,
                    "assigned_at": lbs.created_at,
                    "role": "Batch Student"
                })

        instructor_assignments = CourseInstructor.objects.filter(user=user).select_related('course')
        for ci in instructor_assignments:
            if ci.course:
                data.append({
                    "id": f"ci_{ci.id}",
                    "course_id": ci.course.id,
                    "title": ci.course.title,
                    "thumbnail": request.build_absolute_uri(ci.course.thumbnail.url) if ci.course.thumbnail else None,
                    "assigned_at": ci.created_at,
                    "role": ci.get_role_display() if hasattr(ci, 'get_role_display') else ci.role
                })
            
        unique_courses = { c['course_id']: c for c in data }.values()

        # Admin "Access" switch state per course (CourseAccessPause).
        from courses.models import CourseAccessPause
        active_pauses = {
            p.course_id: p for p in CourseAccessPause.objects.filter(
                student=user, resumed_at__isnull=True,
            ).select_related('paused_by')
        }
        result = []
        for c in unique_courses:
            result.append({**c, **_course_pause_state(active_pauses.get(c['course_id']))})
        return Response(result)

    @action(detail=True, methods=['post'], url_path='course-access')
    def course_access(self, request, pk=None):
        """
        Pause or resume this user's access to one course (the admin "Access"
        switch). Body: {"course_id": <id>, "paused": true|false, "reason": "..."}.
        Pausing records a CourseAccessPause; resuming closes it. Enrolments,
        batch places, purchases, attendance and Zoom records are never changed,
        so resuming restores access exactly as before. Both are idempotent and
        written to the admin audit log.
        """
        user = self.get_object()
        from courses.models import Course, CourseAccessPause
        from .models import AdminAuditLog

        course_id = request.data.get('course_id')
        paused = request.data.get('paused')
        if not course_id or not isinstance(paused, bool):
            return Response({"error": "course_id and paused (true/false) are required."}, status=status.HTTP_400_BAD_REQUEST)
        course = get_object_or_404(Course, id=course_id)
        reason = str(request.data.get('reason') or '').strip()[:500]

        with transaction.atomic():
            active = (
                CourseAccessPause.objects.select_for_update()
                .filter(student=user, course=course, resumed_at__isnull=True)
                .first()
            )
            if paused and not active:
                active = CourseAccessPause.objects.create(
                    student=user, course=course, reason=reason, paused_by=request.user,
                )
                AdminAuditLog.record(
                    actor=request.user, action='COURSE_ACCESS_PAUSED', target_type='User', target_id=str(user.id),
                    description=f"Paused course #{course.id} access for user #{user.id}.",
                    metadata={'course_id': course.id, 'pause_id': active.id, 'reason': reason},
                )
                # Tell the student (in-app + WhatsApp) once the pause is saved.
                _pause = active
                transaction.on_commit(lambda: _notify_course_access(_pause, resumed=False))
            elif not paused and active:
                active.resumed_at = timezone.now()
                active.resumed_by = request.user
                active.save(update_fields=['resumed_at', 'resumed_by'])
                AdminAuditLog.record(
                    actor=request.user, action='COURSE_ACCESS_RESUMED', target_type='User', target_id=str(user.id),
                    description=f"Resumed course #{course.id} access for user #{user.id}.",
                    metadata={'course_id': course.id, 'pause_id': active.id},
                )
                _resumed = active
                transaction.on_commit(lambda: _notify_course_access(_resumed, resumed=True))
                active = None

        if active is not None:
            active = CourseAccessPause.objects.select_related('paused_by').get(pk=active.pk)
        return Response({"course_id": course.id, **_course_pause_state(active)})

    @action(detail=True, methods=['get'])
    def purchases(self, request, pk=None):
        user = self.get_object()
        from orders.models import Purchase
        purchases = Purchase.objects.filter(user=user).select_related('course').order_by('-created_at')
        data = []
        for p in purchases:
            data.append({
                "id": p.id,
                "course_title": p.course.title,
                "amount": p.amount,
                "status": p.status,
                "created_at": p.created_at
            })
        return Response(data)

    @action(detail=True, methods=['post'])
    def assign_course(self, request, pk=None):
        user = self.get_object()
        course_id = request.data.get('course_id')
        payment_status = request.data.get('payment_status', 'SUCCESS') # SUCCESS or PENDING
        
        if not course_id:
            return Response({"error": "course_id is required"}, status=status.HTTP_400_BAD_REQUEST)
        
        from courses.models import Course
        from orders.models import Purchase
        
        try:
            course = Course.objects.get(id=course_id)
        except Course.DoesNotExist:
            return Response({"error": "Course not found"}, status=status.HTTP_404_NOT_FOUND)
            
        # Check if already purchased
        if Purchase.objects.filter(user=user, course=course, status='SUCCESS').exists():
            return Response({"error": "User already has this course"}, status=status.HTTP_400_BAD_REQUEST)

        amount = request.data.get('amount', course.price)

        from django.db import transaction
        from orders.services import fulfill_purchase
        # Phase 3.1: wrapped in atomic() so the Purchase row and its
        # fulfillment (Enrollment + notification) either both happen or
        # neither does -- no change to the existing behavior otherwise.
        with transaction.atomic():
            purchase = Purchase.objects.create(
                user=user,
                course=course,
                amount=amount,
                status=payment_status
            )

            # If created directly as SUCCESS (the default), this must grant
            # access the same way every other "successful payment" path does --
            # previously this silently created a paid-looking Purchase with no
            # Enrollment and no notification. See orders/services.py.
            fulfill_purchase(purchase, previous_status='PENDING')

        return Response({"message": f"Successfully assigned {course.title} to {user.username}"})

    @action(detail=True, methods=['post'])
    def mark_purchase_paid(self, request, pk=None):
        user = self.get_object()
        purchase_id = request.data.get('purchase_id')
        
        if not purchase_id:
            return Response({"error": "purchase_id is required"}, status=status.HTTP_400_BAD_REQUEST)
            
        from django.db import transaction
        from orders.models import Purchase
        from orders.services import fulfill_purchase
        try:
            # Phase 3.1: same select_for_update()+atomic() treatment as
            # AdminPurchaseViewSet.mark_paid -- this is the second of the
            # two separate "mark paid" endpoints/frontends the Phase 3 audit
            # found, so it needs the identical concurrency fix.
            with transaction.atomic():
                purchase = Purchase.objects.select_for_update().get(id=purchase_id, user=user)
                previous_status = purchase.status
                purchase.status = Purchase.Status.SUCCESS
                purchase.save()

                # Same fulfillment path as every other "mark paid" action -- this
                # previously did NOT enroll the user, unlike
                # AdminPurchaseViewSet.mark_paid, which did. See
                # orders/services.py for the single source of truth.
                fulfill_purchase(purchase, previous_status)

            return Response({"message": "Successfully marked as paid!"})
        except Purchase.DoesNotExist:
            return Response({"error": "Purchase record not found"}, status=status.HTTP_404_NOT_FOUND)

    @action(detail=True, methods=['post'])
    def unassign_course(self, request, pk=None):
        user = self.get_object()
        course_id = request.data.get('course_id')
        
        if not course_id:
            return Response({"error": "course_id is required"}, status=status.HTTP_400_BAD_REQUEST)
            
        from courses.models import Enrollment
        
        from courses.models import LiveBatchStudent, CourseInstructor

        deleted_enrollments, _ = Enrollment.objects.filter(user=user, course_id=course_id).delete()
        deleted_instructors, _ = CourseInstructor.objects.filter(user=user, course_id=course_id).delete()
        deleted_batches, _ = LiveBatchStudent.objects.filter(student=user, batch__course_id=course_id).delete()

        if deleted_enrollments or deleted_instructors or deleted_batches:
            return Response({"message": "Successfully unassigned the course."})
        else:
            return Response({"error": "The user is not assigned to this course."}, status=status.HTTP_404_NOT_FOUND)

    @action(detail=True, methods=['post'])
    def enroll_course(self, request, pk=None):
        user = self.get_object()
        course_id = request.data.get('course_id')
        
        if not course_id:
            return Response({"error": "course_id is required"}, status=status.HTTP_400_BAD_REQUEST)
            
        from courses.models import Course, Enrollment
        course = get_object_or_404(Course, id=course_id)
        
        Enrollment.objects.get_or_create(user=user, course=course)
        return Response({"message": f"Successfully enrolled {user.username} in {course.title}."})

    @action(detail=True, methods=['get'])
    def teacher_students(self, request, pk=None):
        teacher = self.get_object()
        if not teacher.is_teacher:
            return Response({"error": "User is not a teacher"}, status=status.HTTP_400_BAD_REQUEST)

        from courses.models import Course
        from django.db.models import Q

        # CourseInstructor is now the canonical "who teaches this course"
        # relationship; the Enrollment condition is kept only as a fallback
        # for legacy teachers not yet captured by a CourseInstructor row
        # (see courses.CourseViewSet.get_queryset for the same pattern).
        teacher_courses = Course.objects.filter(
            Q(instructors__user=teacher, instructors__role='TEACHER') |
            Q(enrollments__user=teacher)
        ).distinct()

        # Get students enrolled in these courses
        students = User.objects.filter(
            is_student=True,
            is_teacher=False,
            is_superuser=False
        ).filter(
            Q(enrollments__course__in=teacher_courses)
        ).distinct().order_by('-date_joined')

        serializer = self.get_serializer(students, many=True)
        return Response(serializer.data)

    @action(detail=True, methods=['get', 'patch'], url_path='teacher-profile')
    def teacher_profile(self, request, pk=None):
        """Admin view/edit of any user's TeacherProfile."""
        target = self.get_object()
        if not target.is_teacher:
            return Response({"error": "User is not a teacher."}, status=status.HTTP_400_BAD_REQUEST)
        profile, _ = TeacherProfile.objects.get_or_create(user=target)
        if request.method == 'GET':
            return Response(TeacherProfileSerializer(profile).data)
        serializer = TeacherProfileSerializer(profile, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)

    @action(detail=True, methods=['get', 'patch'], url_path='mentor-profile')
    def mentor_profile(self, request, pk=None):
        """Admin view/edit of any user's MentorProfile."""
        target = self.get_object()
        if not target.is_mentor:
            return Response({"error": "User is not a mentor."}, status=status.HTTP_400_BAD_REQUEST)
        profile, _ = MentorProfile.objects.get_or_create(user=target)
        if request.method == 'GET':
            return Response(MentorProfileSerializer(profile).data)
        serializer = MentorProfileSerializer(profile, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)

from django.db.models import Sum
from courses.models import Course
from orders.models import Purchase

class AdminStatsView(APIView):
    permission_classes = [IsSuperAdminOrAdmin]

    def get(self, request):
        from django.core.cache import cache
        cache_key = 'admin_overview_stats_v2'
        try:
            cached_data = cache.get(cache_key)
            if cached_data is not None:
                return Response(cached_data)
        except Exception:
            pass

        from django.utils import timezone
        import datetime
        from django.db.models import Sum, Count, OuterRef, Exists, Q
        from django.db.models.functions import TruncMonth
        from courses.models import Course, Enrollment, AssignmentSubmission, LiveClass
        from orders.models import Purchase, Subscription
        from finance.models import Payout, Refund

        now = timezone.now()
        start_of_week = now - datetime.timedelta(days=7)
        start_of_month = now - datetime.timedelta(days=30)

        # Users (single aggregate query instead of 7 separate COUNT queries)
        student_q = Q(is_student=True, is_teacher=False, is_superuser=False)
        user_aggs = User.objects.aggregate(
            total_students=Count('id', filter=student_q),
            new_students_week=Count('id', filter=student_q & Q(date_joined__gte=start_of_week)),
            new_students_month=Count('id', filter=student_q & Q(date_joined__gte=start_of_month)),
            active_students=Count('id', filter=student_q & Q(is_active=True)),
            inactive_students=Count('id', filter=student_q & Q(is_active=False)),
            total_teachers=Count('id', filter=Q(is_teacher=True, is_superuser=False)),
            total_mentors=Count('id', filter=Q(is_mentor=True, is_superuser=False)),
        )
        total_students = user_aggs['total_students']
        new_students_week = user_aggs['new_students_week']
        new_students_month = user_aggs['new_students_month']
        active_students = user_aggs['active_students']
        inactive_students = user_aggs['inactive_students']
        total_teachers = user_aggs['total_teachers']
        # Admin Dashboard Completion gap fix: nav wants "Teachers/Mentors"
        # together, and the overview previously reported teachers only.
        total_mentors = user_aggs['total_mentors']

        # Courses (single aggregate query instead of 3 separate COUNT queries)
        course_aggs = Course.objects.aggregate(
            total_courses=Count('id'),
            active_courses=Count('id', filter=Q(is_published=True)),
            draft_courses=Count('id', filter=Q(is_published=False)),
        )
        total_courses = course_aggs['total_courses']
        active_courses = course_aggs['active_courses']
        draft_courses = course_aggs['draft_courses']
        
        top_courses_qs = Course.objects.annotate(enrollment_count=Count('enrollments')).order_by('-enrollment_count')[:5]
        top_courses = []
        for c in top_courses_qs:
            top_courses.append({
                "id": c.id,
                "title": c.title,
                "enrollments": c.enrollment_count
            })

        # Payments & Revenue (strictly exclude Apple StoreKit Sandbox test transactions)
        billable_purchases = Purchase.objects.exclude(apple_environment=Purchase.AppleEnvironment.SANDBOX)
        purchase_aggs = billable_purchases.aggregate(
            revenue=Sum('amount', filter=Q(status='SUCCESS')),
            current_month_revenue=Sum('amount', filter=Q(status='SUCCESS', created_at__gte=start_of_month)),
            success_payments=Count('id', filter=Q(status='SUCCESS')),
            pending_payments=Count('id', filter=Q(status='PENDING')),
            failed_payments=Count('id', filter=Q(status='FAILED')),
        )
        revenue = purchase_aggs['revenue'] or 0.00
        current_month_revenue = purchase_aggs['current_month_revenue'] or 0.00
        success_payments = purchase_aggs['success_payments']
        pending_payments = purchase_aggs['pending_payments']
        failed_payments = purchase_aggs['failed_payments']

        # Monthly breakdown
        monthly_rev = billable_purchases.filter(status='SUCCESS') \
            .annotate(month=TruncMonth('created_at')) \
            .values('month') \
            .annotate(total=Sum('amount')) \
            .order_by('month')
        revenue_breakdown = []
        for item in monthly_rev:
            month_date = item['month']
            month_str = month_date.strftime("%B %Y") if month_date else "Unknown"
            revenue_breakdown.append({
                "month": month_str,
                "total": float(item['total'] or 0.00)
            })

        # Enrollments (single aggregate query instead of 2 separate COUNT queries)
        enroll_aggs = Enrollment.objects.aggregate(
            total_enrollments=Count('id'),
            new_enrollments_month=Count('id', filter=Q(enrolled_at__gte=start_of_month)),
        )
        total_enrollments = enroll_aggs['total_enrollments']
        new_enrollments_month = enroll_aggs['new_enrollments_month']
        
        paid_enrollments_count = billable_purchases.filter(
            status='SUCCESS',
            course_id__isnull=False
        ).values('user_id', 'course_id').distinct().count()
        manual_enrollments_count = max(0, total_enrollments - paid_enrollments_count)

        # Recent Activity
        recent_reg_qs = User.objects.filter(is_student=True, is_teacher=False, is_superuser=False).order_by('-date_joined')[:5]
        recent_registrations = []
        for u in recent_reg_qs:
            name = f"{u.first_name} {u.last_name}".strip() or u.username
            recent_registrations.append({
                "username": u.username,
                "name": name,
                "email": u.email,
                "date_joined": u.date_joined
            })

        recent_pay_qs = billable_purchases.select_related('user', 'course').order_by('-created_at')[:5]
        recent_payments = []
        for p in recent_pay_qs:
            name = f"{p.user.first_name} {p.user.last_name}".strip() or p.user.username
            recent_payments.append({
                "id": p.id,
                "student_name": name,
                "course_title": p.course.title,
                "amount": float(p.amount),
                "status": p.status,
                "created_at": p.created_at
            })

        recent_enroll_qs = Enrollment.objects.select_related('user', 'course').order_by('-enrolled_at')[:5]
        recent_enrollments = []
        for e in recent_enroll_qs:
            name = f"{e.user.first_name} {e.user.last_name}".strip() or e.user.username
            recent_enrollments.append({
                "id": e.id,
                "student_name": name,
                "course_title": e.course.title,
                "enrolled_at": e.enrolled_at
            })

        # Admin Dashboard Completion gap fix: the operational counters the
        # improved Overview page needs that this endpoint didn't compute
        # before -- each a single .count() over an already-existing
        # queryset, no new business logic, matching every metric above.
        active_subscriptions_count = Subscription.objects.filter(status=Subscription.Status.ACTIVE).count()
        draft_payouts_count = Payout.objects.filter(status=Payout.Status.DRAFT).count()
        approved_payouts_pending_count = Payout.objects.filter(status=Payout.Status.APPROVED).count()
        pending_refunds_count = Refund.objects.filter(status__in=[Refund.Status.REQUESTED, Refund.Status.PROCESSING]).count()
        pending_assignment_grading_count = AssignmentSubmission.objects.filter(status=AssignmentSubmission.Status.SUBMITTED).count()
        upcoming_live_classes_count = LiveClass.objects.filter(
            status=LiveClass.ClassStatus.SCHEDULED, scheduled_start__gte=now,
        ).count()

        recent_refunds_qs = Refund.objects.select_related('customer').order_by('-requested_at')[:5]
        recent_refunds = []
        for r in recent_refunds_qs:
            name = f"{r.customer.first_name} {r.customer.last_name}".strip() or r.customer.username if r.customer else "Unknown"
            recent_refunds.append({
                "id": r.id,
                "customer_name": name,
                "amount": float(r.amount),
                "status": r.status,
                "requested_at": r.requested_at,
            })

        upcoming_live_classes_qs = LiveClass.objects.select_related('course').filter(
            status=LiveClass.ClassStatus.SCHEDULED, scheduled_start__gte=now,
        ).order_by('scheduled_start')[:5]
        upcoming_live_classes = []
        for lc in upcoming_live_classes_qs:
            upcoming_live_classes.append({
                "id": lc.id,
                "title": lc.title,
                "course_title": lc.course.title if lc.course else None,
                "scheduled_start": lc.scheduled_start,
            })

        payload = {
            "total_students": total_students,
            "new_students_week": new_students_week,
            "new_students_month": new_students_month,
            "active_students": active_students,
            "inactive_students": inactive_students,
            "total_teachers": total_teachers,
            "total_mentors": total_mentors,

            "total_courses": total_courses,
            "active_courses": active_courses,  # Published courses
            "draft_courses": draft_courses,
            "top_courses": top_courses,

            "total_revenue": float(revenue),
            "current_month_revenue": float(current_month_revenue),
            "success_payments": success_payments,
            "pending_payments": pending_payments,
            "failed_payments": failed_payments,
            "revenue_breakdown": revenue_breakdown,

            "total_enrollments": total_enrollments,
            "new_enrollments_month": new_enrollments_month,
            "paid_enrollments_count": paid_enrollments_count,
            "manual_enrollments_count": manual_enrollments_count,

            "recent_registrations": recent_registrations,
            "recent_payments": recent_payments,
            "recent_enrollments": recent_enrollments,

            # Admin Dashboard Completion gap fix.
            "active_subscriptions_count": active_subscriptions_count,
            "draft_payouts_count": draft_payouts_count,
            "approved_payouts_pending_count": approved_payouts_pending_count,
            "pending_refunds_count": pending_refunds_count,
            "pending_assignment_grading_count": pending_assignment_grading_count,
            "upcoming_live_classes_count": upcoming_live_classes_count,
            "recent_refunds": recent_refunds,
            "upcoming_live_classes": upcoming_live_classes,
        }
        try:
            cache.set(cache_key, payload, timeout=60)
        except Exception:
            pass
        return Response(payload)

@method_decorator(ensure_csrf_cookie, name='get')
class CurrentUserView(APIView):
    authentication_classes = [JWTCookieAuthentication, SessionAuthentication]

    """
    Payment/subscription CSRF hardening (final release audit finding):
    ensure_csrf_cookie added here -- this is the single most universally-
    called endpoint across the whole authenticated frontend (every page's
    own auth/onboarding check hits GET api/users/me/), so it's the most
    reliable place to guarantee the browser has picked up a csrftoken
    cookie before it ever reaches a payment/subscription action that now
    requires one (see orders/views.py's CSRFEnforcedJWTCookieAuthentication
    and SubscriptionMeView's own copy of this same decorator). Purely
    additive -- does not change this view's response body/logic, and is a
    no-op for mobile (no cookie jar to read a Set-Cookie header into, so
    mobile's own bearer-token calls to this same endpoint are unaffected).
    """
    def get(self, request):
        if not request.user.is_authenticated:
            return Response({"error": "Not authenticated"}, status=status.HTTP_401_UNAUTHORIZED)

        mentor_data = None
        if getattr(request.user, 'is_student', False) and not getattr(request.user, 'is_mentor', False):
            from .models import Mentorship
            active_m = Mentorship.objects.filter(
                student=request.user,
                status=Mentorship.Status.ACTIVE
            ).select_related('mentor').first()
            if active_m and active_m.mentor:
                m_user = active_m.mentor
                m_name = f"{m_user.first_name} {m_user.last_name}".strip() or m_user.username
                mentor_data = {
                    "id": m_user.id,
                    "username": m_user.username,
                    "first_name": m_user.first_name,
                    "last_name": m_user.last_name,
                    "name": m_name,
                    "email": m_user.email,
                }

        # Internal-testing impersonation state: whether this session is an
        # admin viewing AS this user, and (for a superuser) whether the
        # "view as" feature is switched on at all.
        impersonator = None
        impersonator_id = _impersonator_id_from_request(request)
        if impersonator_id is not None:
            admin_user = User.objects.filter(id=impersonator_id).first()
            if admin_user:
                impersonator = {"id": admin_user.id, "name": _display_name(admin_user)}

        return Response({
            "id": request.user.id,
            "username": request.user.username,
            "email": request.user.email,
            "phone_number": request.user.phone_number,
            "first_name": request.user.first_name,
            "last_name": request.user.last_name,
            "student_type": getattr(request.user, 'student_type', ''),
            "state": getattr(request.user, 'state', ''),
            "district": getattr(request.user, 'district', ''),
            "pincode": getattr(request.user, 'pincode', ''),
            "onboarding_data": getattr(request.user, 'onboarding_data', {}),
            "student_id": getattr(request.user, 'student_id', None) or request.user.get_or_create_student_id(),
            "is_student": getattr(request.user, 'is_student', False),
            "is_teacher": getattr(request.user, 'is_teacher', False),
            "is_mentor": getattr(request.user, 'is_mentor', False),
            "is_superuser": request.user.is_superuser,
            "is_staff": request.user.is_staff,
            "is_admin": bool(request.user.is_staff and not request.user.is_superuser),
            "is_onboarded": request.user.is_profile_complete,
            "mentor": mentor_data,
            # Only a superuser is told the feature is on, so the "view as"
            # control never surfaces for anyone who couldn't use it.
            "impersonation_enabled": bool(getattr(settings, 'IMPERSONATION_ENABLED', False)) and request.user.is_superuser,
            "impersonated": impersonator is not None,
            "impersonator": impersonator,
            # Only a superuser is told the app-login-code feature is on, so the
            # "Get app login code" control never surfaces for anyone else.
            "test_login_codes_enabled": bool(getattr(settings, 'TEST_LOGIN_CODES_ENABLED', False)) and request.user.is_superuser,
        })


class MyStudentsView(APIView):
    """
    Self-service "my students" for a teacher or mentor -- unlike
    AdminUserViewSet.teacher_students (IsSuperAdmin-only, admin looking up
    *any* teacher's roster), this lets the caller see their own, with each
    role's students coming from the correct, separate relationship:

    - Teacher: students enrolled in courses the teacher is assigned to via
      CourseInstructor (role=TEACHER), plus the legacy self-enrollment
      fallback for teachers predating that model.
    - Mentor: students explicitly assigned via Mentorship (status=ACTIVE).
      Deliberately NOT derived from course enrollment.
    """
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        user = request.user
        is_mentor = getattr(user, 'is_mentor', False)
        is_teacher = getattr(user, 'is_teacher', False)

        if not (is_mentor or is_teacher):
            return Response(
                {"error": "Only teacher or mentor accounts have a student roster."},
                status=status.HTTP_403_FORBIDDEN
            )

        students_dict = {}

        if is_mentor:
            from .models import Mentorship
            mentorships = Mentorship.objects.filter(
                mentor=user, status=Mentorship.Status.ACTIVE
            ).select_related('student').order_by('-assigned_at')
            for m in mentorships:
                if m.student and m.student.id not in students_dict:
                    students_dict[m.student.id] = m.student

        if is_teacher:
            from courses.models import Course, Enrollment
            from django.db.models import Q
            teacher_courses = Course.objects.filter(
                Q(instructors__user=user, instructors__role='TEACHER') |
                Q(enrollments__user=user)  # legacy fallback, see CourseViewSet.get_queryset
            ).distinct()
            course_students = User.objects.filter(
                is_student=True, is_teacher=False, is_superuser=False,
                enrollments__course__in=teacher_courses
            ).distinct().order_by('-date_joined')
            for s in course_students:
                if s.id not in students_dict:
                    students_dict[s.id] = s

        students = list(students_dict.values())

        from courses.models import Course, Enrollment
        from django.db.models import Q
        assigned_courses = Course.objects.filter(
            Q(instructors__user=user) |
            Q(live_batches__instructor=user) |
            Q(live_batches__mentor=user) |
            Q(enrollments__user=user)
        ).distinct()
        courses_by_student = {}
        if students_dict:
            for uid, ctitle in Enrollment.objects.filter(
                user_id__in=list(students_dict.keys()),
                course__in=assigned_courses
            ).values_list('user_id', 'course__title'):
                if ctitle not in courses_by_student.setdefault(uid, []):
                    courses_by_student[uid].append(ctitle)

        data = [{
            "id": s.id,
            "username": s.username,
            "first_name": s.first_name,
            "last_name": s.last_name,
            "email": s.email,
            "phone_number": s.phone_number,
            "is_active": s.is_active,
            "date_joined": s.date_joined,
            "enrolled_courses": courses_by_student.get(s.id, []),
        } for s in students]
        return Response(data)

class OnboardingFieldsView(APIView):
    permission_classes = [AllowAny]

    def get(self, request):
        from .models import OnboardingField
        fields = OnboardingField.objects.all().order_by('order')
        data = []
        for f in fields:
            data.append({
                "name": f.name,
                "label": f.label,
                "type": f.field_type,
                "required": f.is_required,
                "options": f.options,
                "order": f.order,
            })
        return Response(data)

class SaveProfileView(APIView):
    authentication_classes = [JWTCookieAuthentication, SessionAuthentication]
    permission_classes = [IsAuthenticated]

    def post(self, request):
        if not request.user.is_authenticated:
            return Response({"error": "Not authenticated"}, status=status.HTTP_401_UNAUTHORIZED)
            
        data = request.data
        user = request.user
        was_complete = user.is_profile_complete

        # Merge or update onboarding_data
        from .erp_leads import ERP_MARKER_KEY
        existing_data = user.onboarding_data or {}
        if isinstance(data, dict):
            # The ERP hand-off marker is server-owned: a client may never set or clear it.
            existing_data.update({k: v for k, v in data.items() if k != ERP_MARKER_KEY})
            user.onboarding_data = existing_data

        # Student Type handling (Career Academy vs Regular)
        st = data.get('student_type') or data.get('learning_track')
        if st:
            st_clean = str(st).strip()
            if st_clean.lower() in ['career academy', 'career_academy', 'career']:
                user.student_type = User.StudentType.CAREER_ACADEMY
            elif st_clean.lower() in ['regular']:
                user.student_type = User.StudentType.REGULAR
            elif st_clean in [User.StudentType.CAREER_ACADEMY, User.StudentType.REGULAR]:
                user.student_type = st_clean

        # Handle full_name, first_name, last_name
        full_name = data.get('full_name') or data.get('name')
        if full_name and isinstance(full_name, str):
            parts = full_name.strip().split(maxsplit=1)
            user.first_name = parts[0]
            user.last_name = parts[1] if len(parts) > 1 else ''
        else:
            if 'first_name' in data and data['first_name']:
                user.first_name = str(data['first_name']).strip()
            if 'last_name' in data and data['last_name']:
                user.last_name = str(data['last_name']).strip()

        # Handle contact details
        phone = data.get('phone_number') or data.get('phone') or data.get('mobile_no')
        if phone and not user.phone_number:
            from .phone import normalize_phone, same_phone_users
            normalized_phone = normalize_phone(phone, strict=True)
            if not normalized_phone:
                msg = "Enter a valid mobile number with its country code, e.g. +91 98765 43210 or +353 87 123 4567."
                # "error" is what the mobile and web onboarding screens display.
                return Response({"error": msg, "phone_number": [msg]}, status=status.HTTP_400_BAD_REQUEST)
            if same_phone_users(normalized_phone, exclude_pk=user.pk):
                msg = "This mobile number is already linked to another account."
                return Response({"error": msg, "phone_number": [msg]}, status=status.HTTP_400_BAD_REQUEST)
            user.phone_number = normalized_phone

        email = data.get('email')
        if email and (not user.email or user.email.endswith('@example.com')):
            user.email = str(email).strip()

        # Parent's mobile number (the onboarding "parent contact" field): saved as the
        # student's parent_phone, which can also be used to log in to this account.
        parent_raw = None
        for key in ('parent_phone', 'parent_contact', 'parent_mobile', 'parent_number'):
            if isinstance(data, dict) and key in data and str(data.get(key) or '').strip():
                parent_raw = data.get(key)
                break
        if parent_raw is not None:
            from .phone import normalize_phone
            normalized_parent = normalize_phone(str(parent_raw), strict=True)
            if not normalized_parent:
                msg = "Enter the parent's mobile number with its country code, e.g. +91 98765 43210."
                return Response({"error": msg, "parent_phone": [msg]}, status=status.HTTP_400_BAD_REQUEST)
            user.parent_phone = normalized_parent

        # Handle location details
        if 'state' in data and data['state']:
            user.state = str(data['state']).strip()
        if 'district' in data and data['district']:
            user.district = str(data['district']).strip()
        if 'pincode' in data and data['pincode']:
            user.pincode = str(data['pincode']).strip()

        user.is_onboarded = True
        user.save()

        # First time this student's profile is complete: hand them to the ERP as a lead
        # (the ERP sorts new lead vs duplicate). Background task; never blocks the student.
        if not was_complete and user.is_profile_complete:
            from .erp_leads import queue_signup_for_erp
            queue_signup_for_erp(user)

        return Response({
            "message": "Profile saved successfully",
            "is_onboarded": user.is_profile_complete,
            "student_type": user.student_type,
            "first_name": user.first_name,
            "last_name": user.last_name,
            "email": user.email,
            "phone_number": user.phone_number,
            "state": user.state,
            "district": user.district,
            "pincode": user.pincode,
        })

from google.oauth2 import id_token
from google.auth.transport import requests as google_requests


def google_oauth_audiences():
    """
    Production Environment Verification follow-up. Builds the list of
    Google OAuth client ids MobileGoogleLoginView will accept as a token's
    `aud` claim, read fresh from settings on every call (deliberately NOT
    a precomputed module-level constant in core/settings.py -- that would
    be fixed at process start and wouldn't respond to Django's
    override_settings() test helper patching these individual variables).
    See GOOGLE_MOBILE_CLIENT_ID's own comment in core/settings.py for what
    each of the three settings is for. Deduplicated, order-preserving,
    empty entries dropped.
    """
    candidates = [settings.GOOGLE_MOBILE_CLIENT_ID, settings.GOOGLE_OAUTH_CLIENT_ID, settings.GOOGLE_ANDROID_CLIENT_ID]
    return [client_id for client_id in dict.fromkeys(candidates) if client_id]


class MobileGoogleLoginView(APIView):
    authentication_classes = []
    permission_classes = [AllowAny]

    def post(self, request):
        token = request.data.get('token')
        if not token:
            return Response({"error": "No token provided"}, status=status.HTTP_400_BAD_REQUEST)

        # Production Environment Verification follow-up: at least one
        # acceptable audience must be configured for this endpoint to
        # safely accept any login. Degrades in isolation (this one
        # endpoint returns an error) rather than crashing the whole app at
        # boot, the same precedent RAZORPAY_WEBHOOK_SECRET already
        # established for a not-yet-configured feature.
        audiences = google_oauth_audiences()
        if not audiences:
            logger.error("MobileGoogleLoginView called but no Google OAuth client ID is configured.")
            return Response(
                {"error": "Google Sign-In is not fully configured on the server."},
                status=status.HTTP_503_SERVICE_UNAVAILABLE,
            )

        try:
            # Phase 3.9: `audience=` was previously omitted entirely --
            # verify_oauth2_token only checked the token's signature and
            # expiry, not WHICH OAuth client it was issued for. That meant
            # a validly-signed Google ID token from ANY Google OAuth
            # client (not just this app's own) would be accepted here.
            #
            # Production Environment Verification follow-up: `audience`
            # now accepts a LIST of acceptable client ids (google-auth's
            # underlying jwt.decode supports `str or list`, confirmed
            # against the installed package) rather than exactly one --
            # this app legitimately issues Google ID tokens whose `aud`
            # claim may be either the Web-application client (reused as
            # mobile's `webClientId`, see LoginScreen.tsx) or, in future,
            # a separate Android-type client. The token is accepted if its
            # audience matches ANY entry in this list.
            idinfo = id_token.verify_oauth2_token(
                token, google_requests.Request(), audience=audiences, clock_skew_in_seconds=10,
            )

            email = idinfo.get('email')
            if not email:
                return Response({"error": "Google token did not contain an email"}, status=status.HTTP_400_BAD_REQUEST)

            # Get or create user
            user, created = User.objects.get_or_create(email=email, defaults={
                'username': email.split('@')[0] + str(random.randint(1000, 9999)),
                'first_name': idinfo.get('given_name', ''),
                'last_name': idinfo.get('family_name', '')
            })

            # Generate JWT Tokens
            refresh = RefreshToken.for_user(user)
            
            return Response({
                "message": "Login successful",
                "user_id": user.id,
                "created": created,
                "is_onboarded": user.is_profile_complete,
                "tokens": {
                    "access": str(refresh.access_token),
                    "refresh": str(refresh)
                }
            })

        except ValueError as e:
            # Invalid token
            return Response({"error": str(e)}, status=status.HTTP_400_BAD_REQUEST)

from .models import OnboardingField
from .serializers import OnboardingFieldSerializer

class OnboardingFieldViewSet(viewsets.ModelViewSet):
    queryset = OnboardingField.objects.all().order_by('order')
    serializer_class = OnboardingFieldSerializer
    permission_classes = [IsSuperAdminOrAdmin]


from .models import Mentorship
from .serializers import MentorshipSerializer
from .permissions import IsSuperAdminOrReadOnlyMentorship


class MentorshipViewSet(viewsets.ModelViewSet):
    """
    The explicit, persistent student<->mentor relationship (see Mentorship
    model). Admin/staff manage assignments; a mentor sees only their own
    students, a student sees only their own mentors -- enforced here, not
    just hidden in the frontend.
    """
    serializer_class = MentorshipSerializer
    permission_classes = [permissions.IsAuthenticated, IsSuperAdminOrReadOnlyMentorship]
    pagination_class = AdminUserPagination

    def get_queryset(self):
        user = self.request.user
        qs = Mentorship.objects.all().select_related('student', 'mentor', 'assigned_by')
        status_param = self.request.query_params.get('status')
        if status_param:
            qs = qs.filter(status=status_param)

        search = (self.request.query_params.get('search') or self.request.query_params.get('q') or '').strip()
        if search:
            qs = qs.filter(
                Q(student__first_name__icontains=search) |
                Q(student__last_name__icontains=search) |
                Q(student__username__icontains=search) |
                Q(student__email__icontains=search) |
                Q(student__phone_number__icontains=search) |
                Q(mentor__first_name__icontains=search) |
                Q(mentor__last_name__icontains=search) |
                Q(mentor__username__icontains=search)
            )

        if user.is_superuser or user.is_staff:
            # Admin use, e.g. a specific user's detail page: ?student= or
            # ?mentor= narrows the "see everything" queryset, same pattern
            # as LiveClassViewSet's ?instructor=/?student= filters.
            student_id = self.request.query_params.get('student')
            if student_id:
                qs = qs.filter(student_id=student_id)
            mentor_id = self.request.query_params.get('mentor')
            if mentor_id:
                qs = qs.filter(mentor_id=mentor_id)
            return qs
        if getattr(user, 'is_mentor', False):
            return qs.filter(mentor=user)
        return qs.filter(student=user)

    def list(self, request, *args, **kwargs):
        queryset = self.filter_queryset(self.get_queryset())
        if request.query_params.get('page'):
            page = self.paginate_queryset(queryset)
            if page is not None:
                serializer = self.get_serializer(page, many=True)
                return self.get_paginated_response(serializer.data)
        if not request.query_params.get('student') and not request.query_params.get('mentor'):
            try:
                limit = min(int(request.query_params.get('limit', 200)), 1000)
            except (ValueError, TypeError):
                limit = 200
            queryset = queryset[:limit]
        serializer = self.get_serializer(queryset, many=True)
        return Response(serializer.data)

    def perform_create(self, serializer):
        serializer.save(assigned_by=self.request.user)


from .models import TeacherProfile, MentorProfile
from .serializers import TeacherProfileSerializer, MentorProfileSerializer


class MyTeacherProfileView(APIView):
    """
    Self-service Teacher profile (professional info, kept separate from
    User -- see TeacherProfile model). Created lazily on first access so
    every existing teacher account keeps working without a data migration.
    """
    permission_classes = [permissions.IsAuthenticated]

    def _get_profile_or_403(self, request):
        if not getattr(request.user, 'is_teacher', False):
            return None, Response({"error": "Only teacher accounts have a teacher profile."}, status=status.HTTP_403_FORBIDDEN)
        profile, _ = TeacherProfile.objects.get_or_create(user=request.user)
        return profile, None

    def get(self, request):
        profile, error = self._get_profile_or_403(request)
        if error:
            return error
        return Response(TeacherProfileSerializer(profile).data)

    def patch(self, request):
        profile, error = self._get_profile_or_403(request)
        if error:
            return error
        serializer = TeacherProfileSerializer(profile, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)


class MyMentorProfileView(APIView):
    """Self-service Mentor profile -- see MentorProfile model."""
    permission_classes = [permissions.IsAuthenticated]

    def _get_profile_or_403(self, request):
        if not getattr(request.user, 'is_mentor', False):
            return None, Response({"error": "Only mentor accounts have a mentor profile."}, status=status.HTTP_403_FORBIDDEN)
        profile, _ = MentorProfile.objects.get_or_create(user=request.user)
        return profile, None

    def get(self, request):
        profile, error = self._get_profile_or_403(request)
        if error:
            return error
        return Response(MentorProfileSerializer(profile).data)

    def patch(self, request):
        profile, error = self._get_profile_or_403(request)
        if error:
            return error
        serializer = MentorProfileSerializer(profile, data=request.data, partial=True)
        serializer.is_valid(raise_exception=True)
        serializer.save()
        return Response(serializer.data)


from rest_framework import generics
from rest_framework.pagination import PageNumberPagination
from .models import AdminAuditLog
from .serializers import AdminAuditLogSerializer


class AdminAuditLogResultsSetPagination(PageNumberPagination):
    page_size = 20
    page_size_query_param = 'page_size'
    max_page_size = 100


class AdminAuditLogListView(generics.ListAPIView):
    """
    Admin Dashboard Completion gap fix. AdminAuditLog.record() has been
    writing role-change/course-instructor/refund/payout audit entries
    since Phase 3.9, but nothing has ever exposed them through the API --
    Django admin's read-only AdminAuditLogAdmin was the only way to see
    them. Read-only, list-only (matches the model's own admin lock:
    no add/change/delete permission there either).
    """
    serializer_class = AdminAuditLogSerializer
    permission_classes = [IsSuperAdminOrAdmin]
    pagination_class = AdminAuditLogResultsSetPagination

    def get_queryset(self):
        qs = AdminAuditLog.objects.select_related('actor').order_by('-created_at')
        params = self.request.query_params
        action_param = params.get('action')
        if action_param:
            qs = qs.filter(action=action_param)
        target_type = params.get('target_type')
        if target_type:
            qs = qs.filter(target_type=target_type)
        actor_id = params.get('actor_id')
        if actor_id:
            qs = qs.filter(actor_id=actor_id)
        return qs


from django.views import View
from django.shortcuts import redirect
from allauth.socialaccount.internal.flows import signup as flows_signup
from allauth.account.utils import perform_login
from allauth.socialaccount.adapter import get_adapter as get_social_adapter


class AutoCompleteSocialSignupView(View):
    """
    Seamless fallback for allauth's raw 3rdparty signup form (/accounts/3rdparty/signup/).
    If any OAuth callback falls through or a user lands on this URL, this view automatically
    resolves the user (linking by email if they exist, or creating with a unique username if new),
    logs them in immediately, and redirects them to the frontend dashboard or requested next URL.
    """

    def dispatch(self, request, *args, **kwargs):
        sociallogin = flows_signup.get_pending_signup(request)
        frontend_url = getattr(settings, 'FRONTEND_URL', 'https://academy.natyaarts.com')
        if not sociallogin:
            return redirect(f"{frontend_url}/login")

        # Extract email
        email = sociallogin.account.extra_data.get('email')
        if not email and sociallogin.user and sociallogin.user.email:
            email = sociallogin.user.email
        if not email and sociallogin.email_addresses:
            email = sociallogin.email_addresses[0].email

        user = None
        if email:
            user = User.objects.filter(email__iexact=email).first()

        adapter = get_social_adapter(request)

        if user:
            # Existing user: bind social account and proceed
            sociallogin.user = user
            sociallogin.account.user = user
            sociallogin._did_authenticate_by_email = None
            try:
                from allauth.socialaccount.models import SocialAccount
                sa = SocialAccount.objects.filter(
                    provider=sociallogin.account.provider,
                    uid=sociallogin.account.uid
                ).first()
                if sa:
                    if sa.user != user:
                        sa.user = user
                    sa.extra_data = sociallogin.account.extra_data
                    sa.save()
                    sociallogin.account = sa
                else:
                    sociallogin.account.user = user
                    sociallogin.account.save()
            except Exception as e:
                logger.warning(f"Error in AutoCompleteSocialSignupView linking account: {e}")
        else:
            # Brand new user: auto-populate and save user
            try:
                user = adapter.save_user(request, sociallogin, form=None)
            except Exception as e:
                logger.error(f"Error creating user in AutoCompleteSocialSignupView: {e}")
                import re
                base = email.split('@')[0] if email else 'student'
                base = re.sub(r'[^a-zA-Z0-9_]', '', base)[:20] or 'student'
                candidate = base
                counter = 1
                while User.objects.filter(username=candidate).exists():
                    candidate = f"{base}_{counter}"
                    counter += 1
                user = User.objects.create(
                    username=candidate,
                    email=email or f"{candidate}@example.com",
                    first_name=sociallogin.account.extra_data.get('given_name', '')[:30],
                    last_name=sociallogin.account.extra_data.get('family_name', '')[:30],
                )
                user.set_unusable_password()
                user.save()
                sociallogin.user = user
                sociallogin.account.user = user
                try:
                    sociallogin.account.save()
                except Exception:
                    pass

        # Clear pending signup session key
        request.session.pop("socialaccount_sociallogin", None)

        # Determine target redirect URL
        next_url = (
            request.GET.get('next') or
            request.POST.get('next') or
            request.session.get('next')
        )
        if next_url and next_url.startswith('/'):
            target_url = f"{frontend_url.rstrip('/')}{next_url}"
        elif next_url and next_url.startswith(('https://', 'http://')):
            target_url = next_url
        else:
            target_url = f"{frontend_url.rstrip('/')}/dashboard"

        response = perform_login(
            request,
            user,
            email_verification='none',
            redirect_url=target_url,
            signal_kwargs={"sociallogin": sociallogin},
        )

        from users.adapters import attach_jwt_cookies
        return attach_jwt_cookies(response, user)


class WatermarkLookupView(APIView):
    """
    Staff-only administrative endpoint to look up a student by watermark ID (e.g. NAT-XXXXXX).
    Used for incident investigation if leaked video footage containing a watermark is discovered.
    Returns student identity details without exposing passwords, tokens, or sensitive credentials.
    """
    permission_classes = [IsSuperAdminOrAdmin]

    def get(self, request):
        watermark_id = request.query_params.get('id') or request.query_params.get('student_id')
        if not watermark_id:
            return Response(
                {"error": "Watermark ID query parameter 'id' is required."},
                status=status.HTTP_400_BAD_REQUEST
            )

        watermark_id = watermark_id.strip()
        user = User.objects.filter(student_id__iexact=watermark_id).first()
        if not user:
            return Response(
                {"detail": f"Student with watermark ID '{watermark_id}' was not found."},
                status=status.HTTP_404_NOT_FOUND
            )

        return Response({
            "student_id": user.student_id,
            "user_id": user.id,
            "username": user.username,
            "first_name": user.first_name,
            "last_name": user.last_name,
            "email": user.email,
            "phone_number": user.phone_number,
            "parent_name": user.parent_name,
            "parent_phone": user.parent_phone,
            "is_active": user.is_active,
            "is_student": user.is_student,
            "date_joined": user.date_joined,
        })



