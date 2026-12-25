from unittest.mock import MagicMock, patch

from django.contrib.auth import get_user_model
from django.core.cache import cache
from rest_framework import status
from rest_framework.test import APITestCase

from users.models import AdminAuditLog
from datetime import timedelta

from django.utils import timezone

from .models import Moment, MomentComment, MomentLike, MomentView

User = get_user_model()


def make_moment(**kw):
    m = Moment(title=kw.pop('title', 'Adavu practice'), caption=kw.pop('caption', ''), **kw)
    m.video.name = kw.get('video_name', f"moments/test{Moment.objects.count()}.mp4")
    m.save()
    return m


class MomentsTests(APITestCase):
    """Natya Moments: everyone watches; signed-in people like and comment; admins manage."""

    def setUp(self):
        cache.clear()  # throttles
        self.admin = User.objects.create_user(username='m_admin', password='pw', is_staff=True, first_name='Asha', last_name='Nair')
        self.student = User.objects.create_user(
            username='919800000001', password='pw', is_student=True, first_name='Meera', last_name='Krishnan',
        )
        self.other = User.objects.create_user(username='m_other', password='pw', is_student=True)
        self.moment = make_moment(title='Mudras', created_by=self.admin)

    def feed(self):
        return self.client.get('/api/cms/moments/')

    # ---- watching -----------------------------------------------------------

    def test_visitor_sees_published_moments_only(self):
        hidden = make_moment(title='Draft', is_published=False)
        gone = make_moment(title='Removed')
        self.client.force_authenticate(user=self.admin)
        self.client.delete(f'/api/cms/moments-admin/{gone.id}/')
        self.client.force_authenticate(user=None)

        res = self.feed()
        self.assertEqual(res.status_code, status.HTTP_200_OK)
        ids = [m['id'] for m in res.data['results']]
        self.assertEqual(ids, [self.moment.id])
        row = res.data['results'][0]
        self.assertTrue(row['video_url'])
        self.assertFalse(row['liked'])
        self.assertEqual(row['like_count'], 0)
        self.assertNotIn('is_published', row)
        self.assertEqual(self.client.get(f'/api/cms/moments/{hidden.id}/').status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(self.client.get(f'/api/cms/moments/{gone.id}/').status_code, status.HTTP_404_NOT_FOUND)
        self.assertTrue(Moment.objects.filter(pk=gone.id).exists(), "deleting only hides the moment")

    def test_feed_pages(self):
        for i in range(3):
            make_moment(title=f'M{i}')
        first = self.client.get('/api/cms/moments/?limit=2')
        self.assertEqual(len(first.data['results']), 2)
        self.assertEqual(first.data['next_offset'], 2)
        second = self.client.get('/api/cms/moments/?limit=2&offset=2')
        self.assertEqual(len(second.data['results']), 2)
        self.assertIsNone(second.data['next_offset'])

    # ---- Natya TV order: own shuffle, unwatched first ------------------------

    def _old(self, *moments, days=10):
        Moment.objects.filter(pk__in=[m.pk for m in moments]).update(created_at=timezone.now() - timedelta(days=days))

    def _ids(self, url='/api/cms/moments/?limit=30'):
        return [m['id'] for m in self.client.get(url).data['results']]

    def test_watched_videos_go_to_the_end_for_that_person_only(self):
        others = [make_moment(title=f'M{i}') for i in range(5)]
        everyone = [self.moment, *others]
        self._old(*everyone)
        self.client.force_authenticate(user=self.student)
        watched = others[0]
        self.assertEqual(self.client.post(f'/api/cms/moments/{watched.id}/watched/').status_code, 204)
        self.assertEqual(self.client.post(f'/api/cms/moments/{watched.id}/watched/').status_code, 204)
        view = MomentView.objects.get(moment=watched, user=self.student)
        self.assertEqual(view.watch_count, 2)

        ids = self._ids()
        self.assertEqual(sorted(ids), sorted(m.id for m in everyone))
        self.assertEqual(ids[-1], watched.id, "a watched video comes after every unwatched one")

        self.client.force_authenticate(user=self.other)
        self.assertEqual(len(self._ids()), 6)
        self.assertFalse(MomentView.objects.filter(user=self.other).exists())

    def test_each_person_gets_a_shuffle_that_is_stable_across_pages(self):
        many = [make_moment(title=f'M{i}') for i in range(11)]
        self._old(self.moment, *many)
        self.client.force_authenticate(user=self.student)
        seed = str(int(timezone.now().timestamp()) - 60)
        full = self._ids(f'/api/cms/moments/?limit=30&seed={seed}')
        newest_first = [m.id for m in Moment.objects.order_by('-created_at', '-id')]
        self.assertNotEqual(full, newest_first, "the feed is shuffled, not newest first")
        paged = []
        for offset in range(0, 12, 4):
            paged += self._ids(f'/api/cms/moments/?limit=4&offset={offset}&seed={seed}')
        self.assertEqual(paged, full)

        # Watching during this feed does not move videos (no skipped or repeated pages)...
        self.client.post(f'/api/cms/moments/{full[0]}/watched/')
        self.assertEqual(self._ids(f'/api/cms/moments/?limit=30&seed={seed}'), full)
        # ...the next time the feed opens, it goes to the end.
        later = str(int(timezone.now().timestamp()) + 1)
        MomentView.objects.update(created_at=timezone.now() - timedelta(seconds=30))
        self.assertEqual(self._ids(f'/api/cms/moments/?limit=30&seed={later}')[-1], full[0])

        # Another seed, another shuffle (12 videos: the same order by chance is ~1 in 479 million).
        other_seed = str(int(timezone.now().timestamp()) - 3600)
        self.assertNotEqual(self._ids(f'/api/cms/moments/?limit=30&seed={other_seed}')[:11], full[1:])

    def test_new_uploads_come_first_until_watched(self):
        old = [make_moment(title=f'Old{i}') for i in range(4)]
        self._old(self.moment, *old)
        fresh = make_moment(title='Annual day')
        self.client.force_authenticate(user=self.student)
        self.assertEqual(self._ids()[0], fresh.id)
        self.client.post(f'/api/cms/moments/{fresh.id}/watched/')
        MomentView.objects.update(created_at=timezone.now() - timedelta(seconds=30))
        self.assertEqual(self._ids()[-1], fresh.id)

    def test_bad_or_old_seed_is_ignored(self):
        self.client.force_authenticate(user=self.student)
        for seed in ('abc', '99999999999999999999', '1000', ''):
            res = self.client.get(f'/api/cms/moments/?seed={seed}')
            self.assertEqual(res.status_code, 200, seed)
            self.assertEqual([m['id'] for m in res.data['results']], [self.moment.id])

    def test_visitor_watching_saves_nothing_and_hidden_is_404(self):
        self.assertEqual(self.client.post(f'/api/cms/moments/{self.moment.id}/watched/').status_code, 204)
        self.assertFalse(MomentView.objects.exists())
        hidden = make_moment(is_published=False)
        self.client.force_authenticate(user=self.student)
        self.assertEqual(self.client.post(f'/api/cms/moments/{hidden.id}/watched/').status_code, 404)

    def test_admin_sees_view_counts(self):
        for u in (self.student, self.other):
            self.client.force_authenticate(user=u)
            self.client.post(f'/api/cms/moments/{self.moment.id}/watched/')
        self.client.force_authenticate(user=self.admin)
        row = self.client.get('/api/cms/moments-admin/').data['results'][0]
        self.assertEqual(row['view_count'], 2)

    def test_admin_list_pages_with_total(self):
        make_moment(title='Draft', is_published=False)
        for i in range(2):
            make_moment(title=f'M{i}')
        self.client.force_authenticate(user=self.admin)
        first = self.client.get('/api/cms/moments-admin/?limit=2')
        self.assertEqual(first.data['count'], 4, "hidden videos are counted too")
        self.assertEqual(len(first.data['results']), 2)
        last = self.client.get('/api/cms/moments-admin/?limit=2&offset=2')
        self.assertEqual(last.data['count'], 4)
        self.assertEqual(len(last.data['results']), 2)
        self.assertIsNone(last.data['next_offset'])

    # ---- likes --------------------------------------------------------------

    def test_visitor_cannot_like_or_comment(self):
        url = f'/api/cms/moments/{self.moment.id}'
        self.assertEqual(self.client.post(f'{url}/like/').status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertEqual(self.client.post(f'{url}/comments/', {'text': 'hi'}).status_code, status.HTTP_401_UNAUTHORIZED)
        self.assertFalse(MomentLike.objects.exists())
        self.assertFalse(MomentComment.objects.exists())

    def test_like_and_unlike(self):
        self.client.force_authenticate(user=self.student)
        url = f'/api/cms/moments/{self.moment.id}/like/'
        res = self.client.post(url)
        self.assertEqual(res.data, {'liked': True, 'like_count': 1})
        self.assertEqual(self.client.post(url).data['like_count'], 1, "liking twice counts once")
        row = self.feed().data['results'][0]
        self.assertTrue(row['liked'])
        self.assertEqual(row['like_count'], 1)
        self.assertEqual(self.client.delete(url).data, {'liked': False, 'like_count': 0})

    def test_cannot_like_a_hidden_moment(self):
        hidden = make_moment(is_published=False)
        self.client.force_authenticate(user=self.student)
        self.assertEqual(self.client.post(f'/api/cms/moments/{hidden.id}/like/').status_code, status.HTTP_404_NOT_FOUND)

    # ---- comments -----------------------------------------------------------

    def test_comment_shows_first_name_and_initial_only(self):
        self.client.force_authenticate(user=self.student)
        url = f'/api/cms/moments/{self.moment.id}/comments/'
        res = self.client.post(url, {'text': '  Beautiful!  '})
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
        self.assertEqual(res.data['text'], 'Beautiful!')
        self.assertEqual(res.data['author_name'], 'Meera K.')
        self.assertTrue(res.data['is_mine'])
        self.assertFalse(res.data['can_delete'])

        self.client.force_authenticate(user=None)
        listed = self.client.get(url)
        self.assertEqual(listed.data['results'][0]['author_name'], 'Meera K.')
        self.assertNotIn('919800000001', str(listed.data), "never show usernames (often phone numbers)")
        self.assertEqual(self.feed().data['results'][0]['comment_count'], 1)

        self.client.force_authenticate(user=self.other)
        self.assertEqual(self.client.post(url, {'text': 'Nice'}).data['author_name'], 'Natya member')

    def test_comment_validation(self):
        self.client.force_authenticate(user=self.student)
        url = f'/api/cms/moments/{self.moment.id}/comments/'
        self.assertEqual(self.client.post(url, {'text': '   '}).status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(self.client.post(url, {'text': 'x' * 501}).status_code, status.HTTP_400_BAD_REQUEST)

    def test_comments_turned_off(self):
        MomentComment.objects.create(moment=self.moment, user=self.student, text='Earlier comment')
        self.moment.comments_enabled = False
        self.moment.save()
        url = f'/api/cms/moments/{self.moment.id}/comments/'

        self.client.force_authenticate(user=self.student)
        self.assertEqual(self.client.post(url, {'text': 'hi'}).status_code, status.HTTP_403_FORBIDDEN)
        listed = self.client.get(url)
        self.assertEqual(listed.data['results'], [])
        self.assertFalse(listed.data['comments_enabled'])
        self.assertEqual(self.feed().data['results'][0]['comment_count'], 0)

        self.client.force_authenticate(user=self.admin)
        self.assertEqual(len(self.client.get(url).data['results']), 1, "admins still see them")

    def test_only_admins_delete_comments(self):
        comment = MomentComment.objects.create(moment=self.moment, user=self.student, text='Spam')
        url = f'/api/cms/moments/{self.moment.id}/comments/{comment.id}/'
        self.client.force_authenticate(user=self.student)
        self.assertEqual(self.client.delete(url).status_code, status.HTTP_403_FORBIDDEN)

        self.client.force_authenticate(user=self.admin)
        self.assertTrue(self.client.get(f'/api/cms/moments/{self.moment.id}/comments/').data['results'][0]['can_delete'])
        self.assertEqual(self.client.delete(url).status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(self.client.get(f'/api/cms/moments/{self.moment.id}/comments/').data['results'], [])
        comment.refresh_from_db()
        self.assertIsNotNone(comment.deleted_at)
        self.assertEqual(comment.deleted_by, self.admin)
        self.assertTrue(AdminAuditLog.objects.filter(action='MOMENT_COMMENT_DELETED', target_id=str(comment.id)).exists())

    def test_report_shows_up_for_admins(self):
        comment = MomentComment.objects.create(moment=self.moment, user=self.other, text='Rude')
        MomentComment.objects.create(moment=self.moment, user=self.other, text='Fine')
        self.client.force_authenticate(user=self.student)
        url = f'/api/cms/moments/{self.moment.id}/comments/{comment.id}/report/'
        self.assertEqual(self.client.post(url).status_code, status.HTTP_201_CREATED)
        self.assertEqual(self.client.post(url).status_code, status.HTTP_201_CREATED, "reporting twice is fine")

        self.client.force_authenticate(user=self.admin)
        reported = self.client.get(f'/api/cms/moments-admin/{self.moment.id}/comments/?reported=true')
        self.assertEqual([c['id'] for c in reported.data['results']], [comment.id])
        self.assertEqual(reported.data['results'][0]['report_count'], 1)
        admin_row = self.client.get('/api/cms/moments-admin/').data['results'][0]
        self.assertEqual(admin_row['reported_comment_count'], 1)
        self.assertEqual(admin_row['comment_count'], 2)

    # ---- admin ----------------------------------------------------------------

    def test_students_cannot_use_admin_endpoints(self):
        self.client.force_authenticate(user=self.student)
        self.assertEqual(self.client.get('/api/cms/moments-admin/').status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(self.client.post('/api/cms/moments-admin/upload/start/', {
            'file_name': 'a.mp4', 'file_size': 10,
        }).status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(self.client.patch(f'/api/cms/moments-admin/{self.moment.id}/', {
            'is_published': False,
        }).status_code, status.HTTP_403_FORBIDDEN)
        self.assertEqual(self.client.delete(f'/api/cms/moments-admin/{self.moment.id}/').status_code, status.HTTP_403_FORBIDDEN)

    @patch('cms.moments._bucket', return_value='bucket')
    @patch('cms.moments._client')
    def test_upload_start_checks_the_file(self, client, _bucket):
        client.return_value = MagicMock(generate_presigned_url=MagicMock(return_value='https://s3.example/put'))
        self.client.force_authenticate(user=self.admin)
        url = '/api/cms/moments-admin/upload/start/'
        res = self.client.post(url, {'file_name': 'dance.MOV', 'file_size': 1000})
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
        self.assertEqual(res.data['upload_url'], 'https://s3.example/put')
        self.assertEqual(res.data['content_type'], 'video/quicktime')
        params = client.return_value.generate_presigned_url.call_args.kwargs['Params']
        self.assertTrue(params['Key'].startswith('moments/') and params['Key'].endswith('.mov'))

        self.assertEqual(self.client.post(url, {'file_name': 'a.gif', 'file_size': 10}).status_code, 400)
        self.assertEqual(self.client.post(url, {'file_name': 'a.mp4', 'file_size': 0}).status_code, 400)
        self.assertEqual(self.client.post(url, {'file_name': 'a.mp4', 'file_size': 501 * 1024 * 1024}).status_code, 400)

    @patch('cms.moments.uploaded_size', return_value=12345)
    @patch('cms.moments._bucket', return_value='bucket')
    @patch('cms.moments._client')
    def test_upload_finish_adds_the_moment(self, client, _bucket, _size):
        client.return_value = MagicMock(generate_presigned_url=MagicMock(return_value='https://s3.example/put'))
        self.client.force_authenticate(user=self.admin)
        token = self.client.post('/api/cms/moments-admin/upload/start/', {
            'file_name': 'clip.mp4', 'file_size': 12345,
        }).data['upload_token']

        other_admin = User.objects.create_user(username='m_admin2', password='pw', is_staff=True)
        self.client.force_authenticate(user=other_admin)
        res = self.client.post('/api/cms/moments-admin/upload/finish/', {'upload_token': token})
        self.assertEqual(res.status_code, status.HTTP_403_FORBIDDEN)

        self.client.force_authenticate(user=self.admin)
        res = self.client.post('/api/cms/moments-admin/upload/finish/', {
            'upload_token': token, 'title': ' Jathi practice ', 'caption': 'Day 3', 'is_published': 'false',
            'comments_enabled': True,
        }, format='json')
        self.assertEqual(res.status_code, status.HTTP_201_CREATED, res.data)
        self.assertEqual(res.data['title'], 'Jathi practice')
        self.assertFalse(res.data['is_published'])
        self.assertEqual(res.data['video_size'], 12345)
        moment = Moment.objects.get(pk=res.data['id'])
        self.assertTrue(moment.video.name.startswith('moments/'))
        self.assertTrue(AdminAuditLog.objects.filter(action='MOMENT_UPLOADED', target_id=str(moment.id)).exists())

        again = self.client.post('/api/cms/moments-admin/upload/finish/', {'upload_token': token}, format='json')
        self.assertEqual(again.data['id'], moment.id, "a repeated finish does not add a second moment")
        self.assertNotIn(moment.id, [m['id'] for m in self.feed().data['results']], "unpublished stays hidden")

    @patch('cms.moments.uploaded_size', return_value=None)
    @patch('cms.moments._bucket', return_value='bucket')
    @patch('cms.moments._client')
    def test_upload_finish_needs_the_file_in_storage(self, client, _bucket, _size):
        client.return_value = MagicMock(generate_presigned_url=MagicMock(return_value='https://s3.example/put'))
        self.client.force_authenticate(user=self.admin)
        token = self.client.post('/api/cms/moments-admin/upload/start/', {
            'file_name': 'clip.mp4', 'file_size': 10,
        }).data['upload_token']
        res = self.client.post('/api/cms/moments-admin/upload/finish/', {'upload_token': token})
        self.assertEqual(res.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(Moment.objects.count(), 1)

    def test_admin_edits_hides_and_deletes(self):
        self.client.force_authenticate(user=self.admin)
        url = f'/api/cms/moments-admin/{self.moment.id}/'
        res = self.client.patch(url, {'title': 'New title', 'comments_enabled': False, 'is_published': False}, format='json')
        self.assertEqual(res.status_code, status.HTTP_200_OK, res.data)
        self.assertEqual(res.data['title'], 'New title')
        self.assertFalse(res.data['comments_enabled'])
        self.assertFalse(res.data['is_published'])
        self.assertTrue(AdminAuditLog.objects.filter(action='MOMENT_UPDATED').exists())
        self.assertEqual(len(self.client.get('/api/cms/moments-admin/').data['results']), 1)

        self.client.force_authenticate(user=None)
        self.assertEqual(self.feed().data['results'], [])

        self.client.force_authenticate(user=self.admin)
        self.assertEqual(self.client.delete(url).status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(self.client.get('/api/cms/moments-admin/').data['results'], [])
        self.assertEqual(self.client.patch(url, {'title': 'x'}, format='json').status_code, status.HTTP_404_NOT_FOUND)
        self.moment.refresh_from_db()
        self.assertIsNotNone(self.moment.deleted_at)
        self.assertTrue(self.moment.video.name, "the video is kept")
        self.assertTrue(AdminAuditLog.objects.filter(action='MOMENT_DELETED').exists())
