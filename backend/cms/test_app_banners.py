import shutil
import tempfile
from datetime import timedelta
from io import BytesIO

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from django.utils import timezone
from PIL import Image
from rest_framework.test import APITestCase

from courses.models import Course, Module, VideoLesson
from users.models import AdminAuditLog
from .models import AppBanner

User = get_user_model()
MEDIA = tempfile.mkdtemp()
ADMIN = '/api/cms/app-banners-admin/'


def picture(size=(2400, 1200), kind='PNG', mode='RGBA'):
    out = BytesIO()
    Image.new(mode, size, (200, 30, 30, 0) if mode == 'RGBA' else (200, 30, 30)).save(out, kind)
    return SimpleUploadedFile(f'offer.{kind.lower()}', out.getvalue(), content_type=f'image/{kind.lower()}')


@override_settings(
    MEDIA_ROOT=MEDIA,
    STORAGES={
        'default': {'BACKEND': 'django.core.files.storage.FileSystemStorage'},
        'staticfiles': {'BACKEND': 'django.contrib.staticfiles.storage.StaticFilesStorage'},
    },
)
class AppBannerTests(APITestCase):
    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        shutil.rmtree(MEDIA, ignore_errors=True)

    def setUp(self):
        self.admin = User.objects.create_user(username='b_admin', password='pw', is_staff=True)
        self.student = User.objects.create_user(username='b_student', password='pw', is_student=True)
        self.course = Course.objects.create(title='Basics', description='', price=0, is_published=True, course_type='RECORDED')
        VideoLesson.objects.create(module=Module.objects.create(course=self.course, title='R1'), title='L1')
        self.client.force_authenticate(self.admin)

    def shown(self, platform='android'):
        self.client.force_authenticate(self.student)
        res = self.client.get(f'/api/cms/app-banners/?platform={platform}')
        self.client.force_authenticate(self.admin)
        self.assertEqual(res.status_code, 200)
        return res.data['results']

    def add(self, expect=201, fmt='multipart', **data):
        res = self.client.post(ADMIN, data, format=fmt)
        self.assertEqual(res.status_code, expect, res.data)
        return res.data

    def test_nothing_added_shows_nothing(self):
        self.assertEqual(self.shown(), [])

    def test_only_admins_manage_and_only_signed_in_people_read(self):
        self.client.force_authenticate(self.student)
        self.assertEqual(self.client.get(ADMIN).status_code, 403)
        self.assertEqual(self.client.post(ADMIN, {'title': 'x'}).status_code, 403)
        self.client.force_authenticate(None)
        self.assertEqual(self.client.get('/api/cms/app-banners/').status_code, 401)

    def test_picture_is_made_phone_sized(self):
        row = self.add(image=picture(), is_active='true', link_type='NONE')
        self.assertEqual(row['image_ratio'], 2.0)
        self.assertEqual(row['status'], 'LIVE')
        saved = Image.open(AppBanner.objects.get(pk=row['id']).image)
        self.assertEqual((saved.format, saved.size), ('JPEG', (1600, 800)))
        self.assertEqual(saved.getpixel((5, 5)), (20, 20, 20))  # see-through parts get the app's card colour
        banner = self.shown()[0]
        self.assertTrue(banner['image_url'].startswith('http') and banner['image_key'])
        self.assertIsNone(banner['link'])
        self.assertTrue(AdminAuditLog.objects.filter(action='APP_BANNER_ADDED').exists())

    def test_refuses_files_that_are_not_pictures(self):
        bad = SimpleUploadedFile('offer.png', b'<svg onload=alert(1)>', content_type='image/png')
        self.assertIn('JPG, PNG or WebP', self.add(400, image=bad, is_active='true')['detail'])
        self.assertIn('JPG, PNG or WebP', self.add(400, image=picture(kind='GIF', mode='RGB'))['detail'])

    def test_needs_a_picture_or_a_title(self):
        self.assertEqual(self.add(400, message='Hello', is_active='true')['detail'], 'Add a picture or a title.')
        row = self.add(title='Happy Onam', is_active='true')
        self.assertEqual(self.shown()[0]['title'], 'Happy Onam')
        res = self.client.patch(f"{ADMIN}{row['id']}/", {'title': ''}, format='json')
        self.assertEqual(res.status_code, 400)

    def test_shows_only_between_start_and_end(self):
        now = timezone.now()
        rows = {}
        for name, start, end in [
            ('later', now + timedelta(hours=1), None), ('over', None, now - timedelta(minutes=1)),
            ('now', now - timedelta(hours=1), now + timedelta(hours=1)),
        ]:
            rows[name] = self.add(
                title=name, is_active='true', starts_at=start.isoformat() if start else '', ends_at=end.isoformat() if end else '',
            )['status']
        self.assertEqual(rows, {'later': 'SCHEDULED', 'over': 'ENDED', 'now': 'LIVE'})
        self.assertEqual([b['title'] for b in self.shown()], ['now'])
        problem = self.add(400, title='x', starts_at=now.isoformat(), ends_at=now.isoformat())
        self.assertEqual(problem['detail'], 'The end must be after the start.')

    def test_switch_off_and_delete(self):
        a, b = self.add(title='A', is_active='true'), self.add(title='B', is_active='true')
        self.client.patch(f"{ADMIN}{a['id']}/", {'is_active': False}, format='json')
        self.assertEqual([x['title'] for x in self.shown()], ['B'])
        self.assertEqual(self.client.delete(f"{ADMIN}{b['id']}/").status_code, 204)
        self.assertEqual(self.shown(), [])
        self.assertEqual([x['title'] for x in self.client.get(ADMIN).data['results']], ['A'])
        self.assertTrue(AppBanner.objects.filter(pk=b['id']).exists())  # hidden, not erased

    def test_newest_first_and_reorder(self):
        ids = [self.add(title=t, is_active='true')['id'] for t in 'ABC']
        self.assertEqual([x['title'] for x in self.shown()], ['C', 'B', 'A'])
        self.assertEqual(self.client.post(f'{ADMIN}reorder/', {'ids': ids}, format='json').status_code, 200)
        self.assertEqual([x['title'] for x in self.shown()], ['A', 'B', 'C'])
        self.assertEqual(self.client.post(f'{ADMIN}reorder/', {'ids': ids[:2]}, format='json').status_code, 400)
        self.assertEqual(self.client.post(f'{ADMIN}reorder/', {'ids': ['x', 1, 2]}, format='json').status_code, 400)

    def test_iphone_only_when_ticked(self):
        self.add(title='Offer', is_active='true')
        self.add(title='Wishes', is_active='true', show_on_iphone='true')
        self.assertEqual([x['title'] for x in self.shown('ios')], ['Wishes'])
        self.assertEqual(len(self.shown('android')), 2)

    def test_course_button(self):
        self.add(title='New course', is_active='true', link_type='COURSE', course=self.course.id)
        banner = self.shown()[0]
        self.assertEqual(banner['link'], {'type': 'course', 'course_id': self.course.id})
        self.assertEqual(banner['button_text'], 'View course')
        self.assertEqual([c['id'] for c in self.client.get(ADMIN).data['courses']], [self.course.id])
        # A course students can no longer open loses its button; the banner stays.
        Course.objects.filter(pk=self.course.pk).update(is_published=False)
        self.assertIsNone(self.shown()[0]['link'])

    def test_course_button_needs_a_course_students_can_open(self):
        live = Course.objects.create(title='Live', description='', price=0, is_published=True, course_type='LIVE')
        self.assertIn('Choose the course', self.add(400, title='x', link_type='COURSE')['detail'])
        self.assertIn('recorded course', self.add(400, title='x', link_type='COURSE', course=live.id)['detail'])

    def test_link_button_is_https_only(self):
        for bad in ('javascript:alert(1)', 'http://example.com', 'https://', 'example.com', ''):
            self.assertIn('https://', self.add(400, title='x', link_type='LINK', link_url=bad)['detail'])
        row = self.add(title='x', is_active='true', link_type='LINK', link_url='https://wa.me/910000000000', button_text='Enquire')
        self.assertEqual(self.shown()[0]['link'], {'type': 'link', 'url': 'https://wa.me/910000000000'})
        # Switching the button off clears the link.
        self.client.patch(f"{ADMIN}{row['id']}/", {'link_type': 'NONE'}, format='json')
        self.assertIsNone(self.shown()[0]['link'])
        self.assertEqual(AppBanner.objects.get(pk=row['id']).link_url, '')

    def test_edit_keeps_or_removes_the_picture(self):
        row = self.add(title='x', image=picture(), is_active='true')
        url = f"{ADMIN}{row['id']}/"
        self.assertTrue(self.client.patch(url, {'title': 'y', 'starts_at': ''}, format='multipart').data['image_url'])
        res = self.client.patch(url, {'remove_image': 'true'}, format='multipart')
        self.assertIsNone(res.data['image_url'])
        self.assertIsNone(res.data['image_ratio'])
