"""
Hand new app sign-ups to the ERP (Natya CRM) as leads.

Flow: a student finishes the first-time profile questions (SaveProfileView) ->
queue_signup_for_erp() -> Celery task send_signup_to_erp_task -> send_signup_to_erp()
POSTs to settings.ERP_SIGNUP_WEBHOOK_URL (an ERP campaign webhook).

The ERP does the sorting by exact phone/email: a new person becomes a lead in the
campaign (round-robin to its sales reps); a person it already knows becomes a
duplicate lead linked to the original record. Nothing here ever decides that.

Each user is sent at most once: ERP_MARKER_KEY in onboarding_data records the
successful hand-off. The user can never set or clear that key (SaveProfileView
drops it from client input).
"""
import logging

import requests
from django.conf import settings
from django.contrib.auth import get_user_model
from django.db import transaction
from django.utils import timezone

logger = logging.getLogger('users.erp_leads')

ERP_MARKER_KEY = '_erp_lead'
TIMEOUT = (5, 20)  # connect, read (seconds)

# Placeholder emails the LMS or the ERP make up for accounts with no real email.
_FAKE_EMAIL_SUFFIXES = ('@example.com', '@webhook.temp')


class ErpTemporaryError(Exception):
    """Worth retrying later: network trouble or the ERP is down / overloaded."""


def is_enabled():
    return bool(getattr(settings, 'ERP_SIGNUP_WEBHOOK_URL', ''))


def _real_email(user):
    email = (user.email or '').strip()
    if not email or email.lower().endswith(_FAKE_EMAIL_SUFFIXES):
        return ''
    return email


def skip_reason(user):
    """Why this user must not go to the ERP, or '' when they should."""
    if not is_enabled():
        return 'switched off'
    if not user.is_student or user.is_staff or user.is_superuser or user.is_teacher or getattr(user, 'is_mentor', False):
        return 'not a student'
    review_phone = getattr(settings, 'APP_REVIEW_PHONE_NUMBER', '')
    if review_phone and user.phone_number == review_phone:
        return 'app review demo account'
    if not user.phone_number and not _real_email(user):
        return 'no phone or email'
    if (user.onboarding_data or {}).get(ERP_MARKER_KEY):
        return 'already sent'
    return ''


def build_payload(user):
    track = {'CAREER_ACADEMY': 'Career Academy', 'REGULAR': 'Regular'}.get(user.student_type or '', '')
    return {
        'first_name': (user.first_name or '').strip() or 'Unknown',
        'last_name': (user.last_name or '').strip(),
        'mobile': user.phone_number or '',
        'email': _real_email(user),
        # Not read by the ERP today; sent so it can be shown there later without an LMS change.
        'source': 'Natya app sign-up',
        'learning_track': track,
        'lms_user_id': user.pk,
    }


def send_signup_to_erp(user_id):
    """
    POST one user to the ERP. Returns a short result string.
    Raises ErpTemporaryError when it should be retried.
    """
    User = get_user_model()
    user = User.objects.filter(pk=user_id).first()
    if user is None:
        return 'user gone'
    reason = skip_reason(user)
    if reason:
        return f'skipped: {reason}'

    try:
        resp = requests.post(settings.ERP_SIGNUP_WEBHOOK_URL, json=build_payload(user), timeout=TIMEOUT)
    except requests.RequestException as exc:
        raise ErpTemporaryError(f'network: {exc.__class__.__name__}') from exc

    if resp.status_code >= 500 or resp.status_code == 429:
        raise ErpTemporaryError(f'ERP HTTP {resp.status_code}')
    if resp.status_code not in (200, 201):
        # 401 = wrong/disabled campaign link, 400 = ERP refused the data. Retrying won't help.
        logger.error('ERP lead hand-off refused for user %s: HTTP %s', user_id, resp.status_code)
        return f'refused: HTTP {resp.status_code}'

    try:
        body = resp.json()
    except ValueError:
        body = {}
    result = 'duplicate' if body.get('is_duplicate') else 'new lead'
    marker = {'sent_at': timezone.now().isoformat(), 'result': result, 'crm_id': str(body.get('crm_id') or '')}
    with transaction.atomic():
        locked = User.objects.select_for_update().get(pk=user_id)
        data = dict(locked.onboarding_data or {})
        data[ERP_MARKER_KEY] = marker
        User.objects.filter(pk=user_id).update(onboarding_data=data)
    logger.info('ERP lead hand-off for user %s: %s %s', user_id, result, marker['crm_id'])
    return result


def queue_signup_for_erp(user):
    """Called right after a student completes onboarding. Never raises."""
    if skip_reason(user):
        return

    def _enqueue():
        try:
            from .tasks import send_signup_to_erp_task
            send_signup_to_erp_task.delay(user.pk)
        except Exception:
            logger.exception('Could not queue ERP lead hand-off for user %s', user.pk)

    transaction.on_commit(_enqueue)
