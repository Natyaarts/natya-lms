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
from datetime import timedelta

import requests
from django.conf import settings
from django.contrib.auth import get_user_model
from django.core.cache import cache
from django.db import transaction
from django.utils import timezone
from django.utils.dateparse import parse_datetime

logger = logging.getLogger('users.erp_leads')

ERP_MARKER_KEY = '_erp_lead'
TIMEOUT = (5, 20)  # connect, read (seconds)
LOCK_SECONDS = 120  # longer than one POST can take
SWEEP_MIN_AGE = timedelta(minutes=15)  # leave fresh sign-ups to the instant hand-off
SWEEP_BATCH = 50
# HTTP codes that mean the campaign link itself is wrong or disabled: every user would fail the same way.
LINK_PROBLEM_CODES = (401, 403, 404)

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

    The instant task, its retries and the sweep can meet on the same user; a short
    cache lock plus a fresh marker check inside it keeps the ERP from getting them twice.
    """
    lock_key = f'erp_lead_send:{user_id}'
    if not cache.add(lock_key, 1, LOCK_SECONDS):
        return 'skipped: being sent'
    try:
        return _send_locked(user_id)
    finally:
        cache.delete(lock_key)


def _write_marker(user_id, marker):
    User = get_user_model()
    with transaction.atomic():
        locked = User.objects.select_for_update().get(pk=user_id)
        data = dict(locked.onboarding_data or {})
        data[ERP_MARKER_KEY] = marker
        User.objects.filter(pk=user_id).update(onboarding_data=data)


def _send_locked(user_id):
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
        logger.error('ERP lead hand-off refused for user %s: HTTP %s', user_id, resp.status_code)
        if resp.status_code not in LINK_PROBLEM_CODES:
            # The ERP refused this person's data: mark it so the sweep stops trying.
            # A wrong/disabled link (401/403/404) is not marked: once fixed, everyone is sent.
            _write_marker(user_id, {'sent_at': timezone.now().isoformat(), 'result': 'refused',
                                    'http': resp.status_code})
        return f'refused: HTTP {resp.status_code}'

    try:
        body = resp.json()
    except ValueError:
        body = {}
    result = 'duplicate' if body.get('is_duplicate') else 'new lead'
    marker = {'sent_at': timezone.now().isoformat(), 'result': result, 'crm_id': str(body.get('crm_id') or '')}
    _write_marker(user_id, marker)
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


def sweep_since():
    raw = getattr(settings, 'ERP_SIGNUP_SINCE', '')
    since = parse_datetime(raw) if raw else None
    if since is not None and timezone.is_naive(since):
        since = timezone.make_aware(since)
    return since


def pending_signups(now=None):
    """Students who joined since ERP_SIGNUP_SINCE, finished onboarding and were never handed over."""
    since = sweep_since()
    if since is None or not is_enabled():
        return get_user_model().objects.none()
    now = now or timezone.now()
    return (get_user_model().objects
            .filter(is_student=True, is_staff=False, is_superuser=False, is_teacher=False, is_mentor=False,
                    is_onboarded=True, date_joined__gte=since, date_joined__lte=now - SWEEP_MIN_AGE)
            .exclude(student_type='')
            .exclude(onboarding_data__has_key=ERP_MARKER_KEY)
            .order_by('date_joined'))


def sweep_pending_signups():
    """Send up to SWEEP_BATCH missed sign-ups. Stops early when the ERP is down or the link is wrong."""
    counts = {}
    for user_id in pending_signups().values_list('pk', flat=True)[:SWEEP_BATCH]:
        try:
            result = send_signup_to_erp(user_id)
        except ErpTemporaryError as exc:
            logger.warning('ERP sign-up sweep stopped, ERP not reachable: %s', exc)
            counts['stopped: ERP down'] = 1
            break
        counts[result] = counts.get(result, 0) + 1
        if result in ('skipped: app review demo account', 'skipped: no phone or email'):
            # Never sendable: mark so they don't take a sweep slot every 15 minutes.
            _write_marker(user_id, {'sent_at': timezone.now().isoformat(), 'result': result})
        if any(result == f'refused: HTTP {code}' for code in LINK_PROBLEM_CODES):
            counts['stopped: link problem'] = 1
            break
    if counts:
        logger.info('ERP sign-up sweep: %s', counts)
    return counts
