"""Certificate design API: clean defaults, admin-only saving, validation, and per-course designs."""
from django.contrib.auth import get_user_model
from rest_framework import status
from rest_framework.test import APITestCase

from courses.models import Certificate, CertificateTemplate, Course
from courses.services.certificate_design import CLEAN_DEFAULTS

User = get_user_model()
PUBLIC = '/api/courses/certificate-template/'
SAVE = '/api/courses/admin/certificate-template/'
DESIGNS = '/api/courses/admin/certificate-designs/'
PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='


def _course(title):
    return Course.objects.create(title=title, description='', price=0, course_type=Course.CourseType.RECORDED, is_published=True)


class CertificateDesignTests(APITestCase):
    def setUp(self):
        self.admin = User.objects.create_user(username='design_admin', password='x', is_staff=True)
        self.student = User.objects.create_user(username='design_student', password='x')
        self.course = _course('Mohiniyattam Basics')
        self.other = _course('Carnatic Basics')

    def test_default_design_has_no_invented_signatories(self):
        res = self.client.get(PUBLIC)
        self.assertEqual(res.status_code, 200)
        self.assertIsNone(res.data['course'])
        self.assertEqual(res.data['signatory1_name'], '')
        self.assertEqual(res.data['signatory2_name'], '')
        self.assertEqual(res.data['title'], CLEAN_DEFAULTS['title'])

    def test_only_admins_save(self):
        self.client.force_authenticate(self.student)
        self.assertEqual(self.client.post(SAVE, {'title': 'X'}, format='json').status_code, status.HTTP_403_FORBIDDEN)
        self.client.force_authenticate(None)
        self.assertIn(self.client.post(SAVE, {'title': 'X'}, format='json').status_code, (401, 403))
        self.assertFalse(CertificateTemplate.objects.exists())

    def test_new_design_starts_from_clean_defaults(self):
        self.client.force_authenticate(self.admin)
        res = self.client.post(SAVE, {'title': 'Certificate of Achievement'}, format='json')
        self.assertEqual(res.status_code, 200, res.data)
        t = CertificateTemplate.objects.get(course__isnull=True)
        self.assertEqual(t.title, 'Certificate of Achievement')
        self.assertEqual(t.signatory1_name, '')  # not the model's old placeholder name
        self.assertEqual(self.client.get(PUBLIC).data['title'], 'Certificate of Achievement')

    def test_course_design_overrides_default_for_that_course_only(self):
        self.client.force_authenticate(self.admin)
        self.client.post(SAVE, {'title': 'Default title'}, format='json')
        res = self.client.post(SAVE, {'course': self.course.id, 'title': 'Diploma', 'theme': 'royal_maroon'}, format='json')
        self.assertEqual(res.status_code, 200, res.data)
        self.client.force_authenticate(None)
        own = self.client.get(PUBLIC, {'course_id': self.course.id}).data
        self.assertEqual((own['course'], own['title'], own['theme']), (self.course.id, 'Diploma', 'royal_maroon'))
        fallback = self.client.get(PUBLIC, {'course_id': self.other.id}).data
        self.assertEqual((fallback['course'], fallback['title']), (None, 'Default title'))

    def test_designs_list_and_remove(self):
        self.client.force_authenticate(self.admin)
        self.client.post(SAVE, {'course': self.course.id, 'title': 'Diploma'}, format='json')
        data = self.client.get(DESIGNS).data
        flags = {c['id']: c['has_design'] for c in data['courses']}
        self.assertEqual(flags, {self.course.id: True, self.other.id: False})
        self.assertFalse(data['has_default_design'])
        self.assertEqual(self.client.delete(f'{DESIGNS}{self.course.id}/').status_code, 204)
        self.assertFalse(CertificateTemplate.objects.filter(course=self.course).exists())
        self.assertEqual(self.client.delete(f'{DESIGNS}{self.course.id}/').status_code, 404)

    def test_designs_endpoint_is_admin_only(self):
        self.client.force_authenticate(self.student)
        self.assertEqual(self.client.get(DESIGNS).status_code, 403)
        self.client.post(SAVE, {}, format='json')
        self.assertEqual(self.client.delete(f'{DESIGNS}{self.course.id}/').status_code, 403)

    def test_validation(self):
        self.client.force_authenticate(self.admin)
        bad = {
            'theme': 'neon', 'seal_type': 'sticker', 'custom_gold_color': 'gold',
            'logo_url': 'javascript:alert(1)', 'signatory1_signature': 'data:text/html;base64,PGI+',
            'watermark_opacity': 0.9,
        }
        res = self.client.post(SAVE, bad, format='json')
        self.assertEqual(res.status_code, 400)
        self.assertEqual(set(res.data), set(bad))
        self.assertFalse(CertificateTemplate.objects.exists())
        res = self.client.post(SAVE, {'logo_url': 'data:image/png;base64,' + 'A' * 1_600_000}, format='json')
        self.assertEqual(res.status_code, 400)
        self.assertIn('too large', str(res.data['logo_url']))

    def test_valid_pictures_and_choices_are_saved(self):
        self.client.force_authenticate(self.admin)
        good = {
            'logo_url': PNG, 'signatory1_signature': PNG, 'watermark_url': '/img/certificate-emblem.png',
            'seal_type': 'none', 'name_font_style': 'cormorant', 'custom_gold_color': '#A4802F',
            'signatory1_name': 'A Name', 'signatory1_font': 'Pinyon Script', 'watermark_opacity': 0.1,
        }
        res = self.client.post(SAVE, good, format='json')
        self.assertEqual(res.status_code, 200, res.data)
        for key, value in good.items():
            self.assertEqual(res.data[key], value)

    def test_saving_a_design_issues_no_certificates(self):
        self.client.force_authenticate(self.admin)
        self.client.post(SAVE, {'title': 'New'}, format='json')
        self.client.post(SAVE, {'course': self.course.id, 'title': 'New'}, format='json')
        self.assertFalse(Certificate.objects.exists())
