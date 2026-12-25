from django.contrib.auth import get_user_model
from django.core.cache import cache
from rest_framework.test import APITestCase

from cms.models import Moment, MomentComment
from users.models import AdminAuditLog
from .models import Conversation, ConversationParticipant, ConversationType, Message, MessageReport, UserBlock

User = get_user_model()


class BlockingTests(APITestCase):
    """Report and block (App Store Guideline 1.2) in chat and Natya TV comments."""

    def setUp(self):
        cache.clear()
        self.meera = User.objects.create_user(username='919800000011', password='pw', is_student=True, first_name='Meera', last_name='K')
        self.ravi = User.objects.create_user(username='919800000012', password='pw', is_student=True, first_name='Ravi')
        self.admin = User.objects.create_user(username='b_admin', password='pw', is_staff=True, is_superuser=True)
        self.dm = Conversation.objects.create(conversation_type=ConversationType.DIRECT)
        for u in (self.meera, self.ravi):
            ConversationParticipant.objects.create(conversation=self.dm, user=u)

    def say(self, user, text, conversation=None):
        self.client.force_authenticate(user=user)
        return self.client.post(f'/api/chat/conversations/{(conversation or self.dm).id}/messages/', {'content': text}, format='json')

    def read(self, user, conversation=None):
        self.client.force_authenticate(user=user)
        res = self.client.get(f'/api/chat/conversations/{(conversation or self.dm).id}/messages/')
        return [m['content'] for m in res.data['results']]

    def test_block_and_unblock_from_the_list(self):
        self.client.force_authenticate(user=self.meera)
        res = self.client.post('/api/chat/blocks/', {'user_id': self.ravi.id}, format='json')
        self.assertEqual(res.status_code, 201)
        self.assertEqual(self.client.post('/api/chat/blocks/', {'user_id': self.ravi.id}, format='json').status_code, 201)
        self.assertEqual(UserBlock.objects.count(), 1, "blocking twice blocks once")
        rows = self.client.get('/api/chat/blocks/').data['results']
        self.assertEqual([(r['user_id'], r['name']) for r in rows], [(self.ravi.id, 'Ravi')])
        self.assertEqual(self.client.delete(f'/api/chat/blocks/{self.ravi.id}/').status_code, 204)
        self.assertEqual(self.client.get('/api/chat/blocks/').data['results'], [])

    def test_cannot_block_yourself_or_nobody(self):
        self.client.force_authenticate(user=self.meera)
        self.assertEqual(self.client.post('/api/chat/blocks/', {'user_id': self.meera.id}, format='json').status_code, 400)
        self.assertEqual(self.client.post('/api/chat/blocks/', {'user_id': 999999}, format='json').status_code, 404)

    def test_blocked_person_messages_are_hidden_and_direct_chat_stops_both_ways(self):
        self.assertEqual(self.say(self.ravi, 'hello').status_code, 201)
        UserBlock.objects.create(blocker=self.meera, blocked=self.ravi)
        self.assertEqual(self.read(self.meera), [], "the blocker no longer sees their messages")
        self.assertEqual(self.read(self.ravi), ['hello'], "the blocked person sees nothing changed")
        self.assertEqual(self.say(self.ravi, 'are you there').status_code, 403)
        self.assertEqual(self.say(self.meera, 'hi').status_code, 403, "the blocker must unblock first")

        self.client.force_authenticate(user=self.meera)
        chats = self.client.get('/api/chat/conversations/').data
        row = next(c for c in chats if c['id'] == str(self.dm.id))
        self.assertTrue(row['other_participant']['blocked_by_me'])
        self.assertEqual(row['unread_count'], 0, "hidden messages are not counted as unread")

    def test_in_a_group_only_the_blocker_stops_seeing_them(self):
        group = Conversation.objects.create(conversation_type=ConversationType.SUPPORT, title='Help')
        third = User.objects.create_user(username='919800000013', password='pw', is_student=True)
        for u in (self.meera, self.ravi, third):
            ConversationParticipant.objects.create(conversation=group, user=u)
        self.say(self.ravi, 'group hello', group)
        UserBlock.objects.create(blocker=self.meera, blocked=self.ravi)
        self.assertEqual(self.read(self.meera, group), [])
        self.assertEqual(self.read(third, group), ['group hello'])

    def test_report_a_message_shows_in_admin_chat(self):
        self.say(self.ravi, 'rude words')
        msg = Message.objects.get(content='rude words')
        self.client.force_authenticate(user=self.meera)
        res = self.client.post(f'/api/chat/messages/{msg.id}/report/', {'reason': 'Rude'}, format='json')
        self.assertEqual(res.status_code, 201)
        self.client.post(f'/api/chat/messages/{msg.id}/report/', {}, format='json')
        self.assertEqual(MessageReport.objects.count(), 1)
        self.assertTrue(AdminAuditLog.objects.filter(action='CHAT_MESSAGE_REPORTED').exists())

        self.client.force_authenticate(user=self.ravi)
        self.assertEqual(self.client.post(f'/api/chat/messages/{msg.id}/report/').status_code, 400, "not your own")
        outsider = User.objects.create_user(username='919800000014', password='pw', is_student=True)
        self.client.force_authenticate(user=outsider)
        self.assertEqual(self.client.post(f'/api/chat/messages/{msg.id}/report/').status_code, 404)

        self.client.force_authenticate(user=self.admin)
        listed = self.client.get('/api/chat/admin/conversations/?reported=true').data['results']
        self.assertEqual([(c['id'], c['reported_count']) for c in listed], [(str(self.dm.id), 1)])
        msgs = self.client.get(f'/api/chat/admin/conversations/{self.dm.id}/messages/').data['results']
        self.assertEqual(msgs[0]['report_count'], 1)

    def test_natya_tv_block_hides_that_persons_comments(self):
        moment = Moment(title='Adavu')
        moment.video.name = 'moments/t.mp4'
        moment.save()
        comment = MomentComment.objects.create(moment=moment, user=self.ravi, text='mean comment')
        MomentComment.objects.create(moment=moment, user=self.admin, text='lovely')
        self.client.force_authenticate(user=self.meera)
        url = f'/api/cms/moments/{moment.id}/comments/'
        self.assertEqual(len(self.client.get(url).data['results']), 2)
        res = self.client.post(f'{url}{comment.id}/block/')
        self.assertEqual(res.status_code, 201)
        self.assertEqual(res.data['name'], 'Ravi')
        self.assertEqual([c['text'] for c in self.client.get(url).data['results']], ['lovely'])
        self.client.force_authenticate(user=self.ravi)
        self.assertEqual(len(self.client.get(url).data['results']), 2, "others still see it")
        self.assertEqual(self.client.post(f'{url}{comment.id}/block/').status_code, 400, "cannot block yourself")
