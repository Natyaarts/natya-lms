import shutil
import tempfile
from unittest.mock import patch

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from rest_framework import status
from rest_framework.test import APITestCase

from users.models import AdminAuditLog
from .models import HeroSection

User = get_user_model()
TEMP_MEDIA = tempfile.mkdtemp(prefix='cms-test-media-')


def clip(name='class.mp4', content_type='video/mp4', size=2048):
    return SimpleUploadedFile(name, b'\x00' * size, content_type=content_type)


@override_settings(MEDIA_ROOT=TEMP_MEDIA)
class HomepagePreviewVideoTests(APITestCase):
    """The homepage class preview clip: admins upload it, everyone sees it."""

    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        shutil.rmtree(TEMP_MEDIA, ignore_errors=True)

    def setUp(self):
        self.admin = User.objects.create_user(username='cms_admin', password='pw', is_staff=True)
        self.student = User.objects.create_user(username='cms_student', password='pw', is_student=True)
        self.url = '/api/cms/hero-admin/1/'

    def landing(self):
        return self.client.get('/api/cms/landing-page/').data['hero']

    def test_no_clip_by_default(self):
        hero = self.landing()
        self.assertIsNone(hero['preview_video_url'])
        self.assertNotIn('preview_video', hero)
        self.assertEqual(hero['preview_title'], 'Adavu Fundamentals')

    def test_admin_uploads_a_clip_and_the_homepage_shows_it(self):
        self.client.force_authenticate(user=self.admin)
        listed = self.client.get('/api/cms/hero-admin/')
        self.assertEqual(listed.status_code, status.HTTP_200_OK)
        res = self.client.patch(self.url, {
            'preview_video': clip(),
            'preview_title': 'Bharatanatyam Beginners',
            'preview_button_link': 'https://wa.me/910000000000',
        }, format='multipart')
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
        self.assertTrue(res.data['preview_video_url'])
        self.assertTrue(res.data['preview_video_name'].endswith('.mp4'))
        self.assertTrue(AdminAuditLog.objects.filter(action='HOMEPAGE_CONTENT_UPDATED').exists())

        self.client.force_authenticate(user=None)
        hero = self.landing()
        self.assertIn('homepage/preview/', hero['preview_video_url'])
        self.assertEqual(hero['preview_title'], 'Bharatanatyam Beginners')
        self.assertEqual(hero['preview_button_link'], 'https://wa.me/910000000000')

    def test_admin_can_remove_the_clip(self):
        self.client.force_authenticate(user=self.admin)
        HeroSection.objects.get_or_create(id=1)
        self.client.patch(self.url, {'preview_video': clip()}, format='multipart')
        res = self.client.patch(self.url, {'remove_preview_video': 'true'}, format='multipart')
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        self.assertIsNone(res.data['preview_video_url'])
        self.assertIsNone(self.landing()['preview_video_url'])

    def test_rejects_non_video_and_too_large_files(self):
        HeroSection.objects.get_or_create(id=1)
        self.client.force_authenticate(user=self.admin)
        res = self.client.patch(self.url, {'preview_video': clip('notes.pdf', 'application/pdf')}, format='multipart')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        with patch('cms.serializers.PREVIEW_VIDEO_MAX_BYTES', 1000):
            res = self.client.patch(self.url, {'preview_video': clip(size=2000)}, format='multipart')
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('too large', str(res.data['preview_video']))

    def test_enquiry_link_must_be_safe(self):
        HeroSection.objects.get_or_create(id=1)
        self.client.force_authenticate(user=self.admin)
        for bad in ('javascript:alert(1)', '//evil.example', 'wa.me/91000'):
            res = self.client.patch(self.url, {'preview_button_link': bad}, format='json')
            self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST, bad)
        for good in ('https://wa.me/910000000000', '/courses', 'tel:+910000000000', ''):
            res = self.client.patch(self.url, {'preview_button_link': good}, format='json')
            self.assertEqual(res.status_code, status.HTTP_200_OK, good)

    def test_students_cannot_change_the_homepage(self):
        HeroSection.objects.get_or_create(id=1)
        self.client.force_authenticate(user=self.student)
        res = self.client.patch(self.url, {'preview_title': 'x'}, format='json')
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)
