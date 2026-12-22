"""The certificate issuing switch: off by default, nothing is issued or announced while off."""
from django.contrib.auth import get_user_model
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from courses.models import Certificate, CertificateSettings, Enrollment, Module, VideoLesson
from courses.services.certificates import get_or_create_certificate, maybe_issue_certificate_and_notify
from courses.test_completion import _add_single_choice_assessment, _make_course, _pass_assessment
from notifications.models import Notification, NotificationType
from users.models import AdminAuditLog

User = get_user_model()
SWITCH = '/api/courses/admin/certificate-settings/'


class IssuingSwitchTests(APITestCase):
    def setUp(self):
        self.student = User.objects.create_user(username='switch_student', password='pw')
        self.admin = User.objects.create_user(username='switch_admin', password='pw', is_staff=True)
        self.course = _make_course()
        module = Module.objects.create(course=self.course, title='M1', order=1)
        self.lesson = VideoLesson.objects.create(module=module, title='L1', order=1)
        Enrollment.objects.create(user=self.student, course=self.course)

    def _complete_lesson(self):
        self.client.force_authenticate(self.student)
        res = self.client.post(
            reverse('lesson-progress', kwargs={'pk': self.lesson.id}),
            {'last_watched_position': 10, 'video_duration': 10, 'completed': True}, format='json',
        )
        self.assertEqual(res.status_code, status.HTTP_200_OK)

    def _nothing_issued(self):
        self.assertFalse(Certificate.objects.exists())
        self.assertFalse(Notification.objects.filter(notification_type=NotificationType.CERTIFICATE).exists())

    def test_off_by_default(self):
        self.assertFalse(CertificateSettings.issuing_on())
        self.client.force_authenticate(self.admin)
        self.assertEqual(self.client.get(SWITCH).data, {'issuing_enabled': False})

    def test_finishing_a_course_issues_nothing_while_off(self):
        self._complete_lesson()
        self._nothing_issued()

    def test_passing_an_exam_issues_nothing_while_off(self):
        course = _make_course()
        module = Module.objects.create(course=course, title='M1', order=1)
        assessment, question, correct, _wrong = _add_single_choice_assessment(module, max_attempts=3)
        Enrollment.objects.create(user=self.student, course=course)
        self.client.force_authenticate(self.student)
        _pass_assessment(self.client, assessment, correct, question)
        self._nothing_issued()

    def test_service_calls_issue_nothing_while_off(self):
        self._complete_lesson()
        self.assertEqual(get_or_create_certificate(self.course, self.student), (None, False))
        maybe_issue_certificate_and_notify(self.course, self.student)
        self._nothing_issued()

    def test_opening_the_certificate_page_issues_nothing_while_off(self):
        self._complete_lesson()
        res = self.client.get(reverse('certificate-by-course', kwargs={'course_id': self.course.id}))
        self.assertEqual(res.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(res.data['code'], 'certificates_paused')
        self._nothing_issued()

    def test_earlier_certificates_stay_while_off(self):
        CertificateSettings.objects.create(pk=1, issuing_enabled=True)
        self._complete_lesson()
        cert = Certificate.objects.get()
        CertificateSettings.objects.filter(pk=1).update(issuing_enabled=False)
        res = self.client.get(reverse('certificate-by-course', kwargs={'course_id': self.course.id}))
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertEqual(str(res.data['verification_id']), str(cert.verification_id))
        self.assertEqual(Certificate.objects.count(), 1)

    def test_admin_switches_on_and_off_with_audit(self):
        self.client.force_authenticate(self.admin)
        self.assertEqual(self.client.put(SWITCH, {'issuing_enabled': True}, format='json').data, {'issuing_enabled': True})
        self.assertTrue(CertificateSettings.issuing_on())
        self.assertTrue(AdminAuditLog.objects.filter(action='CERTIFICATE_ISSUING_ON').exists())
        self.client.put(SWITCH, {'issuing_enabled': False}, format='json')
        self.assertFalse(CertificateSettings.issuing_on())
        self.assertTrue(AdminAuditLog.objects.filter(action='CERTIFICATE_ISSUING_OFF').exists())

    def test_switching_on_does_not_issue_anything_by_itself(self):
        self._complete_lesson()
        self.client.force_authenticate(self.admin)
        self.client.put(SWITCH, {'issuing_enabled': True}, format='json')
        self._nothing_issued()

    def test_rejects_non_boolean(self):
        self.client.force_authenticate(self.admin)
        self.assertEqual(self.client.put(SWITCH, {'issuing_enabled': 'yes'}, format='json').status_code, 400)
        self.assertFalse(CertificateSettings.issuing_on())

    def test_only_admins(self):
        self.client.force_authenticate(self.student)
        self.assertEqual(self.client.get(SWITCH).status_code, 403)
        self.assertEqual(self.client.put(SWITCH, {'issuing_enabled': True}, format='json').status_code, 403)
        self.client.force_authenticate(None)
        self.assertIn(self.client.put(SWITCH, {'issuing_enabled': True}, format='json').status_code, (401, 403))
        self.assertFalse(CertificateSettings.issuing_on())
