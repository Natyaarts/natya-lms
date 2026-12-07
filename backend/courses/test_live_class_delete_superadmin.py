"""Only a super admin may delete a live class, and every delete is logged (who, when, what)."""
from datetime import timedelta
from unittest.mock import patch

from django.test import TestCase
from django.utils import timezone
from rest_framework.test import APIClient

from users.models import AdminAuditLog, User
from courses.models import Attendance, Course, LiveBatch, LiveClass


class SuperAdminOnlyClassDeleteTests(TestCase):
    def setUp(self):
        self.superadmin = User.objects.create_user(username='boss', password='x', is_superuser=True, is_staff=True)
        self.admin = User.objects.create_user(username='admin1', password='x', is_staff=True)
        self.teacher = User.objects.create_user(username='teach1', password='x', is_teacher=True)
        self.student = User.objects.create_user(username='stud1', password='x')
        course = Course.objects.create(title='Delete course', description='', price=0,
                                       course_type=Course.CourseType.LIVE, is_published=True)
        batch = LiveBatch.objects.create(course=course, instructor=self.teacher, batch_type=LiveBatch.BatchType.GROUP)
        self.live_class = LiveClass.objects.create(
            course=course, batch=batch, instructor=self.teacher, title='Old class',
            scheduled_start=timezone.now() - timedelta(days=2), duration_minutes=60,
            status=LiveClass.ClassStatus.COMPLETED, recording_url='https://example.com/rec.mp4',
            meeting_url='https://meet.example.com/x',
        )
        Attendance.objects.create(live_class=self.live_class, student=self.student, status=Attendance.Status.PRESENT)
        self.url = f'/api/courses/live-classes/{self.live_class.id}/'

    def _delete_as(self, user):
        client = APIClient()
        client.force_authenticate(user)
        return client.delete(self.url)

    def test_admin_cannot_delete(self):
        res = self._delete_as(self.admin)
        self.assertEqual(res.status_code, 403)
        self.assertTrue(LiveClass.objects.filter(pk=self.live_class.pk).exists())
        self.assertFalse(AdminAuditLog.objects.filter(action='LIVE_CLASS_DELETED').exists())

    def test_teacher_of_the_class_cannot_delete(self):
        res = self._delete_as(self.teacher)
        self.assertEqual(res.status_code, 403)
        self.assertTrue(LiveClass.objects.filter(pk=self.live_class.pk).exists())

    def test_student_cannot_delete(self):
        res = self._delete_as(self.student)
        self.assertIn(res.status_code, (403, 404))
        self.assertTrue(LiveClass.objects.filter(pk=self.live_class.pk).exists())

    def test_superadmin_delete_is_logged(self):
        before = timezone.now()
        res = self._delete_as(self.superadmin)
        self.assertEqual(res.status_code, 204)
        self.assertFalse(LiveClass.objects.filter(pk=self.live_class.pk).exists())
        log = AdminAuditLog.objects.get(action='LIVE_CLASS_DELETED')
        self.assertEqual(log.actor, self.superadmin)
        self.assertEqual(log.target_type, 'LiveClass')
        self.assertEqual(log.target_id, str(self.live_class.pk))
        self.assertGreaterEqual(log.created_at, before)
        self.assertIn('Old class', log.description)
        self.assertEqual(log.metadata['title'], 'Old class')
        self.assertEqual(log.metadata['recording_url'], 'https://example.com/rec.mp4')
        self.assertEqual(log.metadata['also_deleted'].get('courses.Attendance'), 1)

    def test_nothing_deleted_when_log_cannot_be_written(self):
        with patch.object(AdminAuditLog, 'record', return_value=None):
            res = self._delete_as(self.superadmin)
        self.assertEqual(res.status_code, 503)
        self.assertTrue(LiveClass.objects.filter(pk=self.live_class.pk).exists())
        self.assertEqual(Attendance.objects.filter(live_class=self.live_class).count(), 1)
