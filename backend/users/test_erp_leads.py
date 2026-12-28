from unittest.mock import MagicMock, patch

import requests
from django.contrib.auth import get_user_model
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from users.erp_leads import ERP_MARKER_KEY, ErpTemporaryError, build_payload, send_signup_to_erp, skip_reason

User = get_user_model()
URL = 'https://erp.test/api/crm/webhooks/campaign/00000000-0000-0000-0000-000000000000/lead/'
PROFILE = {'student_type': 'Regular', 'full_name': 'Nila Raman', 'state': 'Kerala', 'district': 'Thrissur', 'pincode': '680001'}


def _resp(code, body=None):
    r = MagicMock(status_code=code)
    r.json.return_value = body or {}
    return r


def _student(phone='+919812345678', **kw):
    defaults = dict(username=phone, phone_number=phone, is_student=True, is_onboarded=False)
    defaults.update(kw)
    return User.objects.create_user(password=None, **defaults)


@override_settings(ERP_SIGNUP_WEBHOOK_URL=URL, APP_REVIEW_PHONE_NUMBER='+919999900001')
class QueueOnOnboardingTests(TestCase):
    def setUp(self):
        self.client = APIClient()

    def _save(self, user, payload):
        self.client.force_authenticate(user=user)
        with patch('users.tasks.send_signup_to_erp_task.delay') as delay, \
                self.captureOnCommitCallbacks(execute=True):
            res = self.client.post('/api/users/save-profile/', payload, format='json')
        self.assertEqual(res.status_code, 200)
        return delay

    def test_first_completion_queues_once(self):
        user = _student()
        self._save(user, PROFILE).assert_called_once_with(user.pk)

    def test_later_profile_edit_does_not_queue_again(self):
        user = _student()
        self._save(user, PROFILE)
        user.refresh_from_db()
        self._save(user, {'district': 'Palakkad'}).assert_not_called()

    def test_incomplete_profile_does_not_queue(self):
        user = _student()
        self._save(user, {'full_name': 'No Track'}).assert_not_called()  # no student_type yet

    def test_review_demo_account_never_queued(self):
        user = _student(phone='+919999900001')
        self._save(user, PROFILE).assert_not_called()

    def test_client_cannot_set_marker(self):
        user = _student()
        self._save(user, dict(PROFILE, **{ERP_MARKER_KEY: {'sent_at': 'x'}})).assert_called_once()
        user.refresh_from_db()
        self.assertNotIn(ERP_MARKER_KEY, user.onboarding_data)

    @override_settings(ERP_SIGNUP_WEBHOOK_URL='')
    def test_switched_off_without_url(self):
        user = _student()
        self._save(user, PROFILE).assert_not_called()

    def test_queue_failure_never_breaks_onboarding(self):
        user = _student()
        self.client.force_authenticate(user=user)
        with patch('users.tasks.send_signup_to_erp_task.delay', side_effect=RuntimeError('broker down')), \
                self.captureOnCommitCallbacks(execute=True):
            res = self.client.post('/api/users/save-profile/', PROFILE, format='json')
        self.assertEqual(res.status_code, 200)
        self.assertTrue(res.data['is_onboarded'])


@override_settings(ERP_SIGNUP_WEBHOOK_URL=URL, APP_REVIEW_PHONE_NUMBER='+919999900001')
class SendToErpTests(TestCase):
    def setUp(self):
        self.user = _student(first_name='Nila', last_name='Raman', is_onboarded=True,
                             student_type='CAREER_ACADEMY', email='nila@example.com')

    def test_new_lead_payload_and_marker(self):
        with patch('users.erp_leads.requests.post', return_value=_resp(201, {'crm_id': 'NATYA-1234'})) as post:
            self.assertEqual(send_signup_to_erp(self.user.pk), 'new lead')
        url, = post.call_args.args
        body = post.call_args.kwargs['json']
        self.assertEqual(url, URL)
        self.assertEqual((body['first_name'], body['last_name'], body['mobile']), ('Nila', 'Raman', '+919812345678'))
        self.assertEqual(body['email'], '')  # placeholder email never sent
        self.assertEqual(body['learning_track'], 'Career Academy')
        self.user.refresh_from_db()
        self.assertEqual(self.user.onboarding_data[ERP_MARKER_KEY]['crm_id'], 'NATYA-1234')

    def test_duplicate_recorded_and_never_resent(self):
        with patch('users.erp_leads.requests.post', return_value=_resp(200, {'is_duplicate': True, 'crm_id': 'NATYA-9'})):
            self.assertEqual(send_signup_to_erp(self.user.pk), 'duplicate')
        with patch('users.erp_leads.requests.post') as post:
            self.assertEqual(send_signup_to_erp(self.user.pk), 'skipped: already sent')
        post.assert_not_called()

    def test_real_email_is_sent(self):
        User.objects.filter(pk=self.user.pk).update(email='nila@gmail.com')
        self.user.refresh_from_db()
        self.assertEqual(build_payload(self.user)['email'], 'nila@gmail.com')

    def test_erp_down_retries(self):
        for side in (requests.ConnectionError('x'), None):
            kwargs = {'side_effect': side} if side else {'return_value': _resp(502)}
            with patch('users.erp_leads.requests.post', **kwargs), self.assertRaises(ErpTemporaryError):
                send_signup_to_erp(self.user.pk)
        self.user.refresh_from_db()
        self.assertNotIn(ERP_MARKER_KEY, self.user.onboarding_data or {})

    def test_refused_is_not_retried_or_marked(self):
        with patch('users.erp_leads.requests.post', return_value=_resp(401)):
            self.assertEqual(send_signup_to_erp(self.user.pk), 'refused: HTTP 401')
        self.user.refresh_from_db()
        self.assertNotIn(ERP_MARKER_KEY, self.user.onboarding_data or {})

    def test_staff_teacher_mentor_never_sent(self):
        for flag in ('is_staff', 'is_teacher', 'is_mentor', 'is_superuser'):
            u = _student(phone=f'+9198000000{len(flag):02d}', **{flag: True})
            self.assertEqual(skip_reason(u), 'not a student', flag)

    def test_no_contact_skipped(self):
        u = User.objects.create_user(username='nocontact', password=None, is_student=True)
        self.assertEqual(skip_reason(u), 'no phone or email')
