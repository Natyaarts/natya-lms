import shutil
import tempfile
from io import BytesIO
from unittest.mock import MagicMock, patch

from django.contrib.auth import get_user_model
from django.core.files.uploadedfile import SimpleUploadedFile
from django.test import override_settings
from PIL import Image
from rest_framework.test import APITestCase

from users.models import AdminAuditLog
from .models import Program, ProgramMedia

User = get_user_model()
MEDIA = tempfile.mkdtemp(prefix='natya-programs-test-')
LOCAL_STORAGE = {
    'default': {'BACKEND': 'django.core.files.storage.FileSystemStorage'},
    'staticfiles': {'BACKEND': 'django.contrib.staticfiles.storage.StaticFilesStorage'},
}


def picture(name='p.jpg', size=(3000, 2000), fmt='JPEG', exif_rotate=False):
    img = Image.new('RGB', size, (200, 120, 40))
    out = BytesIO()
    kwargs = {}
    if exif_rotate:
        exif = Image.Exif()
        exif[0x0112] = 6  # camera held upright: rotate 90 degrees
        kwargs['exif'] = exif
    img.save(out, fmt, **kwargs)
    return SimpleUploadedFile(name, out.getvalue(), content_type='image/jpeg')


@override_settings(MEDIA_ROOT=MEDIA, STORAGES=LOCAL_STORAGE)
class ProgramsTests(APITestCase):
    """Programs: admins add events with photos and videos; everyone sees shown ones."""

    @classmethod
    def tearDownClass(cls):
        super().tearDownClass()
        shutil.rmtree(MEDIA, ignore_errors=True)

    def setUp(self):
        self.admin = User.objects.create_user(username='p_admin', password='pw', is_staff=True)
        self.student = User.objects.create_user(username='919800000002', password='pw', is_student=True)

    def create(self, **data):
        self.client.force_authenticate(user=self.admin)
        body = {'title': 'Natya Annual Day 2026', 'event_date': '2026-12-28', 'place': 'Kochi',
                'summary': 'Our students on stage', **data}
        res = self.client.post('/api/cms/programs-admin/', body, format='multipart')
        self.assertEqual(res.status_code, 201, res.data)
        return res.data

    def add_photo(self, pid, **kw):
        return self.client.post(f'/api/cms/programs-admin/{pid}/photos/', {'photo': picture(**kw)}, format='multipart')

    def test_admin_creates_a_hidden_program_then_shows_it(self):
        data = self.create()
        self.assertEqual(data['slug'], 'natya-annual-day-2026')
        self.assertFalse(data['is_published'], "new programs stay hidden until switched on")
        self.assertTrue(AdminAuditLog.objects.filter(action='PROGRAM_CREATED').exists())

        self.client.force_authenticate(user=None)
        self.assertEqual(self.client.get('/api/cms/programs/').data['results'], [])
        self.assertEqual(self.client.get('/api/cms/programs/natya-annual-day-2026/').status_code, 404)

        self.client.force_authenticate(user=self.admin)
        self.client.patch(f"/api/cms/programs-admin/{data['id']}/", {'is_published': True}, format='json')
        self.client.force_authenticate(user=None)
        rows = self.client.get('/api/cms/programs/?home=1').data['results']
        self.assertEqual([r['title'] for r in rows], ['Natya Annual Day 2026'])
        self.assertEqual(rows[0]['summary'], 'Our students on stage')
        self.assertNotIn('is_published', rows[0])

    def test_same_title_gets_its_own_link(self):
        self.create()
        self.assertEqual(self.create()['slug'], 'natya-annual-day-2026-2')

    def test_title_is_needed_and_dates_are_checked(self):
        self.client.force_authenticate(user=self.admin)
        res = self.client.post('/api/cms/programs-admin/', {'title': '  '}, format='multipart')
        self.assertEqual(res.status_code, 400)
        res = self.client.post('/api/cms/programs-admin/', {'title': 'X', 'event_date': '28/12/2026'}, format='multipart')
        self.assertEqual(res.status_code, 400)
        self.assertIn('YYYY-MM-DD', res.data['detail'])

    def test_photo_becomes_large_and_preview_and_first_is_cover(self):
        pid = self.create()['id']
        res = self.add_photo(pid)
        self.assertEqual(res.status_code, 201, res.data)
        self.assertEqual((res.data['width'], res.data['height']), (2048, 1365))
        media = ProgramMedia.objects.get(pk=res.data['id'])
        with media.thumb.open() as f:
            self.assertEqual(max(Image.open(f).size), 600)
        program = Program.objects.get(pk=pid)
        self.assertEqual(program.cover.name, media.file.name, "the first photo is the cover until one is chosen")

    def test_upright_camera_photo_is_turned(self):
        pid = self.create()['id']
        res = self.add_photo(pid, size=(1200, 800), exif_rotate=True)
        self.assertEqual((res.data['width'], res.data['height']), (800, 1200))

    def test_png_and_bad_files(self):
        pid = self.create()['id']
        self.assertEqual(self.add_photo(pid, name='a.png', fmt='PNG', size=(400, 300)).status_code, 201)
        junk = SimpleUploadedFile('a.jpg', b'not a picture', content_type='image/jpeg')
        res = self.client.post(f'/api/cms/programs-admin/{pid}/photos/', {'photo': junk}, format='multipart')
        self.assertEqual(res.status_code, 400)
        heic = SimpleUploadedFile('IMG_1.HEIC', b'xx', content_type='image/heic')
        res = self.client.post(f'/api/cms/programs-admin/{pid}/photos/', {'photo': heic}, format='multipart')
        self.assertIn('HEIC', res.data['detail'])

    def test_public_page_lists_photos_and_videos_in_order(self):
        pid = self.create(is_published='true')['id']
        first = self.add_photo(pid).data
        second = self.add_photo(pid).data
        self.client.post(f'/api/cms/programs-admin/{pid}/reorder/', {'ids': [second['id'], first['id']]}, format='json')
        self.client.force_authenticate(user=None)
        page = self.client.get('/api/cms/programs/natya-annual-day-2026/').data
        self.assertEqual([p['id'] for p in page['photos']], [second['id'], first['id']])
        self.assertEqual(page['videos'], [])
        self.assertTrue(page['photos'][0]['thumb_url'])
        listed = self.client.get('/api/cms/programs/').data['results'][0]
        self.assertEqual((listed['photo_count'], listed['video_count']), (2, 0))

    def test_reorder_needs_the_full_list(self):
        pid = self.create()['id']
        a = self.add_photo(pid).data
        self.add_photo(pid)
        res = self.client.post(f'/api/cms/programs-admin/{pid}/reorder/', {'ids': [a['id']]}, format='json')
        self.assertEqual(res.status_code, 400)

    def test_choose_cover_and_removing_the_cover_photo_moves_it(self):
        pid = self.create()['id']
        a = self.add_photo(pid).data
        b = self.add_photo(pid).data
        self.client.patch(f'/api/cms/programs-admin/{pid}/', {'cover_media': b['id']}, format='json')
        mb = ProgramMedia.objects.get(pk=b['id'])
        self.assertEqual(Program.objects.get(pk=pid).cover.name, mb.file.name)
        self.assertEqual(self.client.delete(f"/api/cms/programs-admin/{pid}/media/{b['id']}/").status_code, 204)
        ma = ProgramMedia.objects.get(pk=a['id'])
        self.assertEqual(Program.objects.get(pk=pid).cover.name, ma.file.name)
        self.assertTrue(ProgramMedia.objects.filter(pk=b['id'], deleted_at__isnull=False).exists(), "kept, only hidden")

    @patch('cms.programs.uploaded_size', return_value=50_000_000)
    @patch('cms.programs._bucket', return_value='bucket')
    @patch('cms.programs._client')
    def test_video_upload_and_poster(self, client, _bucket, _size):
        client.return_value = MagicMock(generate_presigned_url=MagicMock(return_value='https://s3.example/put'))
        pid = self.create(is_published='true')['id']
        start = self.client.post(f'/api/cms/programs-admin/{pid}/videos/start/',
                                 {'file_name': 'dance.mp4', 'file_size': 50_000_000}, format='json')
        self.assertEqual(start.status_code, 200, start.data)
        self.assertEqual(start.data['upload_url'], 'https://s3.example/put')
        key = client.return_value.generate_presigned_url.call_args.kwargs['Params']['Key']
        self.assertTrue(key.startswith(f'programs/{pid}/') and key.endswith('.mp4'))

        other = self.create()['id']
        wrong = self.client.post(f'/api/cms/programs-admin/{other}/videos/finish/',
                                 {'upload_token': start.data['upload_token']}, format='json')
        self.assertEqual(wrong.status_code, 403, "a token only works for its own program")

        done = self.client.post(f'/api/cms/programs-admin/{pid}/videos/finish/',
                                {'upload_token': start.data['upload_token'], 'caption': 'Finale'}, format='json')
        self.assertEqual(done.status_code, 201, done.data)
        again = self.client.post(f'/api/cms/programs-admin/{pid}/videos/finish/',
                                 {'upload_token': start.data['upload_token']}, format='json')
        self.assertEqual(again.data['id'], done.data['id'], "sending finish twice adds it once")

        poster = self.client.post(f"/api/cms/programs-admin/{pid}/media/{done.data['id']}/poster/",
                                  {'poster': picture(size=(1080, 1920))}, format='multipart')
        self.assertEqual(poster.status_code, 200, poster.data)
        self.assertEqual(poster.data['height'], 720)

        self.client.force_authenticate(user=None)
        page = self.client.get('/api/cms/programs/natya-annual-day-2026/').data
        self.assertEqual(len(page['videos']), 1)
        self.assertEqual(page['videos'][0]['caption'], 'Finale')
        self.assertTrue(page['videos'][0]['thumb_url'])

    def test_too_big_or_wrong_video(self):
        pid = self.create()['id']
        res = self.client.post(f'/api/cms/programs-admin/{pid}/videos/start/',
                               {'file_name': 'a.avi', 'file_size': 10}, format='json')
        self.assertEqual(res.status_code, 400)
        res = self.client.post(f'/api/cms/programs-admin/{pid}/videos/start/',
                               {'file_name': 'a.mp4', 'file_size': 2 * 1024 ** 3}, format='json')
        self.assertIn('1 GB', res.data['detail'])

    def test_only_admins_change_programs(self):
        pid = self.create()['id']
        self.client.force_authenticate(user=self.student)
        self.assertEqual(self.client.get('/api/cms/programs-admin/').status_code, 403)
        self.assertEqual(self.add_photo(pid).status_code, 403)
        self.assertEqual(self.client.patch(f'/api/cms/programs-admin/{pid}/', {'title': 'x'}, format='json').status_code, 403)
        self.client.force_authenticate(user=None)
        self.assertIn(self.client.get('/api/cms/programs-admin/').status_code, (401, 403))

    def test_deleted_program_disappears_but_stays_in_database(self):
        pid = self.create(is_published='true')['id']
        self.assertEqual(self.client.delete(f'/api/cms/programs-admin/{pid}/').status_code, 204)
        self.client.force_authenticate(user=None)
        self.assertEqual(self.client.get('/api/cms/programs/').data['results'], [])
        self.assertTrue(Program.objects.filter(pk=pid).exists())

    def test_home_shows_only_programs_marked_for_home(self):
        self.create(is_published='true')
        self.create(title='Onam 2026', is_published='true', show_on_home='false')
        self.client.force_authenticate(user=None)
        self.assertEqual([r['title'] for r in self.client.get('/api/cms/programs/?home=1').data['results']],
                         ['Natya Annual Day 2026'])
        self.assertEqual(len(self.client.get('/api/cms/programs/').data['results']), 2)


@override_settings(MEDIA_ROOT=MEDIA, STORAGES=LOCAL_STORAGE)
class ProgramSectionsTests(APITestCase):
    """Photo sections ("Chilanka Pooja", "On stage") and video pictures taken from a photo."""

    def setUp(self):
        self.admin = User.objects.create_user(username='s_admin', password='pw', is_staff=True)
        self.client.force_authenticate(user=self.admin)
        res = self.client.post('/api/cms/programs-admin/', {'title': 'Arangettam 2026', 'is_published': 'true'},
                               format='multipart')
        self.pid = res.data['id']
        self.base = f'/api/cms/programs-admin/{self.pid}'

    def photo(self, section=None):
        body = {'photo': picture(size=(800, 600))}
        if section is not None:
            body['section'] = section
        res = self.client.post(f'{self.base}/photos/', body, format='multipart')
        self.assertEqual(res.status_code, 201, res.data)
        return res.data['id']

    def section(self, name):
        res = self.client.post(f'{self.base}/sections/', {'name': name}, format='json')
        self.assertEqual(res.status_code, 201, res.data)
        return next(s['id'] for s in res.data['sections'] if s['name'] == name)

    def public(self):
        self.client.force_authenticate(user=None)
        page = self.client.get('/api/cms/programs/arangettam-2026/').data
        self.client.force_authenticate(user=self.admin)
        return page

    def test_photos_come_grouped_by_section_and_visitors_see_only_used_sections(self):
        loose = self.photo()
        pooja = self.section('Chilanka Pooja')
        stage = self.section('On stage')
        self.section('Backstage')  # no photos yet
        s1 = self.photo(stage)
        p1 = self.photo(pooja)
        p2 = self.photo(str(pooja))
        page = self.public()
        self.assertEqual([p['id'] for p in page['photos']], [p1, p2, s1, loose])
        self.assertEqual([p['section'] for p in page['photos']], [pooja, pooja, stage, None])
        self.assertEqual([s['name'] for s in page['sections']], ['Chilanka Pooja', 'On stage'])
        admin = self.client.get(f'{self.base}/').data
        self.assertEqual([s['name'] for s in admin['sections']], ['Chilanka Pooja', 'On stage', 'Backstage'])

    def test_move_photos_rename_reorder_and_remove_sections(self):
        a, b, c = self.photo(), self.photo(), self.photo()
        pooja = self.section('Chilanka Pooja')
        stage = self.section('On stage')
        res = self.client.post(f'{self.base}/photos/section/', {'ids': [a, c], 'section': stage}, format='json')
        self.assertEqual(res.status_code, 200, res.data)
        self.client.post(f'{self.base}/photos/section/', {'ids': [b], 'section': pooja}, format='json')
        self.assertEqual([p['id'] for p in self.public()['photos']], [b, a, c])

        res = self.client.post(f'{self.base}/sections/order/', {'ids': [stage, pooja]}, format='json')
        self.assertEqual([s['id'] for s in res.data['sections']], [stage, pooja])
        self.assertEqual([p['id'] for p in self.public()['photos']], [a, c, b])
        self.assertEqual(self.client.post(f'{self.base}/sections/order/', {'ids': [stage]}, format='json').status_code, 400)

        res = self.client.patch(f'{self.base}/sections/{pooja}/', {'name': '  Chilanka   pooja '}, format='json')
        self.assertEqual(next(s['name'] for s in res.data['sections'] if s['id'] == pooja), 'Chilanka pooja')

        res = self.client.delete(f'{self.base}/sections/{stage}/')
        self.assertEqual(res.status_code, 200)
        self.assertEqual(ProgramMedia.objects.filter(pk__in=[a, b, c], deleted_at__isnull=True).count(), 3, "photos stay")
        self.assertIsNone(ProgramMedia.objects.get(pk=a).section_id)

        res = self.client.post(f'{self.base}/photos/section/', {'ids': [b], 'section': None}, format='json')
        self.assertIsNone(ProgramMedia.objects.get(pk=b).section_id)

    def test_names_and_sections_are_checked(self):
        self.section('On stage')
        res = self.client.post(f'{self.base}/sections/', {'name': 'on STAGE'}, format='json')
        self.assertEqual(res.status_code, 400)
        self.assertIn('already', res.data['detail'])
        self.assertEqual(self.client.post(f'{self.base}/sections/', {'name': '   '}, format='json').status_code, 400)

        other = self.client.post('/api/cms/programs-admin/', {'title': 'Other'}, format='multipart').data['id']
        foreign = self.client.post(f'/api/cms/programs-admin/{other}/sections/', {'name': 'X'}, format='json').data['sections'][0]['id']
        res = self.client.post(f'{self.base}/photos/', {'photo': picture(), 'section': foreign}, format='multipart')
        self.assertEqual(res.status_code, 400, "a section of another program is refused")
        a = self.photo()
        res = self.client.post(f'{self.base}/photos/section/', {'ids': [a], 'section': foreign}, format='json')
        self.assertEqual(res.status_code, 400)
        self.assertEqual(self.client.delete(f'{self.base}/sections/{foreign}/').status_code, 404)

    def test_only_admins_change_sections(self):
        student = User.objects.create_user(username='919800000009', password='pw', is_student=True)
        self.client.force_authenticate(user=student)
        self.assertEqual(self.client.post(f'{self.base}/sections/', {'name': 'X'}, format='json').status_code, 403)

    def test_video_picture_from_one_of_the_photos(self):
        a = self.photo()
        video = ProgramMedia.objects.create(program_id=self.pid, kind=ProgramMedia.Kind.VIDEO, file='programs/1/v.mp4', order=5)
        res = self.client.post(f'{self.base}/media/{video.id}/poster/', {'photo': a}, format='json')
        self.assertEqual(res.status_code, 200, res.data)
        photo = ProgramMedia.objects.get(pk=a)
        video.refresh_from_db()
        self.assertEqual(video.thumb.name, photo.thumb.name)
        self.assertTrue(self.public()['videos'][0]['thumb_url'])
        res = self.client.post(f'{self.base}/media/{video.id}/poster/', {'photo': video.id}, format='json')
        self.assertEqual(res.status_code, 400, "a video is not a photo")
