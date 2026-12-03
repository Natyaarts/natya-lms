"""Class group chats: batch teachers open a group for their class, message students one to
one, and share files. Membership always follows the batch. Synthetic accounts only."""
from unittest.mock import patch

from django.core.cache import cache
from django.core.files.uploadedfile import SimpleUploadedFile
from django.db import connection
from django.test import override_settings
from django.test.utils import CaptureQueriesContext
from rest_framework.test import APITestCase

from chat.models import Conversation, ConversationParticipant, ConversationType, Message
from chat.tasks import send_chat_push_notification
from courses.models import Course, CourseAccessPause, LiveBatch, LiveBatchStudent
from notifications.models import DeviceToken
from users.models import User

CONV = "/api/chat/conversations/"


def _user(username, **extra):
    defaults = {"is_student": False}
    defaults.update(extra)
    return User.objects.create_user(username=username, password="x", **defaults)


@override_settings(PASSWORD_HASHERS=["django.contrib.auth.hashers.MD5PasswordHasher"])
@patch("chat.views.send_chat_push_notification")
class ClassGroupChatTests(APITestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        self.admin = User.objects.create_superuser(username="cg_admin", email="cg@example.test", password="x")
        self.teacher = _user("cg_teacher", is_teacher=True, first_name="Athira")
        self.sub = _user("cg_sub", is_teacher=True, first_name="Anu")
        self.mentor = _user("cg_mentor", is_mentor=True)
        self.other = _user("cg_other", is_teacher=True)
        self.s1 = _user("+910000000001", is_student=True, first_name="Asha")
        self.s2 = _user("+910000000002", is_student=True, first_name="")
        self.outsider = _user("cg_outsider", is_student=True)
        self.course = self._course("G 183 CMS")
        self.batch = self._batch(self.course, self.teacher, [self.s1, self.s2])
        self.batch.mentor = self.mentor
        self.batch.save(update_fields=["mentor"])
        self.batch.substitute_teachers.add(self.sub)
        self.other_batch = self._batch(self._course("Other"), self.other, [self.outsider])

    def _course(self, title):
        return Course.objects.create(title=title, description="", price=0, course_type="LIVE", is_published=True)

    def _batch(self, course, teacher, students, batch_type="GROUP"):
        batch = LiveBatch.objects.create(course=course, instructor=teacher, batch_type=batch_type)
        for s in students:
            LiveBatchStudent.objects.create(batch=batch, student=s)
        return batch

    def _as(self, user):
        self.client.force_authenticate(user)
        return self.client

    def _open(self, user, batch=None):
        return self._as(user).post(
            CONV, {"conversation_type": "BATCH_GROUP", "batch_id": (batch or self.batch).id}, format="json"
        )

    def _messages(self, user, cid):
        return self._as(user).get(f"{CONV}{cid}/messages/")

    def _send(self, user, cid, **data):
        return self._as(user).post(f"{CONV}{cid}/messages/", data or {"content": "hi"}, format="multipart")

    def _ids(self, user):
        return [c["id"] for c in self._as(user).get(CONV).json()]

    def _pause(self, student):
        return CourseAccessPause.objects.create(student=student, course=self.course)

    # ---- opening a group ----
    def test_each_batch_teacher_opens_the_same_group(self, _push):
        first = self._open(self.teacher)
        self.assertEqual(first.status_code, 201, first.content)
        self.assertEqual(first.json()["title"], "G 183 CMS")
        for user in (self.sub, self.mentor, self.admin, self.s1):
            again = self._open(user)
            self.assertEqual(again.status_code, 200, again.content)
            self.assertEqual(again.json()["id"], first.json()["id"])
        self.assertEqual(Conversation.objects.filter(batch=self.batch).count(), 1)

    def test_only_this_batch_can_open_it(self, _push):
        self.assertEqual(self._open(self.other).status_code, 400)
        self.assertEqual(self._open(self.outsider).status_code, 400)

    def test_student_cannot_start_the_group(self, _push):
        self.assertEqual(self._open(self.s1).status_code, 400)
        self.assertFalse(Conversation.objects.exists())

    def test_one_to_one_batch_has_no_group(self, _push):
        solo = self._batch(self._course("Solo"), self.teacher, [self.s1], batch_type="ONE_TO_ONE")
        self.assertEqual(self._open(self.teacher, solo).status_code, 400)

    # ---- messages and files ----
    def test_teacher_shares_a_file_and_students_open_it(self, _push):
        cid = self._open(self.teacher).json()["id"]
        sent = self._send(self.teacher, cid, content="Notes", attachment=SimpleUploadedFile(
            "notes.pdf", b"%PDF-1.4 test", content_type="application/pdf"))
        self.assertEqual(sent.status_code, 201, sent.content)
        rows = self._messages(self.s1, cid).json()["results"]
        self.assertEqual(rows[0]["attachment_name"], "notes.pdf")
        mid = rows[0]["id"]
        url = f"/api/chat/messages/{mid}/attachment-url/"
        self.assertEqual(self._as(self.s1).get(url).status_code, 200)
        for user in (self.other, self.outsider):
            self.assertEqual(self._as(user).get(url).status_code, 403)
            self.assertEqual(self._as(user).get(f"/api/chat/messages/{mid}/attachment/").status_code, 403)
            self.assertEqual(self._messages(user, cid).status_code, 403)
            self.assertEqual(self._send(user, cid).status_code, 403)
            self.assertNotIn(cid, self._ids(user))
        Message.objects.get(pk=mid).attachment.delete(save=False)

    def test_student_can_reply(self, _push):
        cid = self._open(self.teacher).json()["id"]
        self.assertEqual(self._send(self.s1, cid).status_code, 201)

    # ---- membership follows the batch ----
    def test_added_student_gets_the_group(self, _push):
        cid = self._open(self.teacher).json()["id"]
        new = _user("cg_new", is_student=True)
        LiveBatchStudent.objects.create(batch=self.batch, student=new)
        self._send(self.teacher, cid)
        self.assertTrue(ConversationParticipant.objects.filter(conversation_id=cid, user=new).exists())
        self.assertIn(cid, self._ids(new))

    def test_removed_student_loses_group_and_files_at_once(self, _push):
        cid = self._open(self.teacher).json()["id"]
        mid = self._send(self.teacher, cid, content="x", attachment=SimpleUploadedFile(
            "n.txt", b"hello", content_type="text/plain")).json()["id"]
        LiveBatchStudent.objects.filter(batch=self.batch, student=self.s1).delete()
        self.assertEqual(self._messages(self.s1, cid).status_code, 403)
        self.assertEqual(self._as(self.s1).get(f"/api/chat/messages/{mid}/attachment-url/").status_code, 403)
        self.assertNotIn(cid, self._ids(self.s1))
        Message.objects.get(pk=mid).attachment.delete(save=False)

    def test_paused_student_is_out_until_resumed(self, _push):
        cid = self._open(self.teacher).json()["id"]
        pause = self._pause(self.s1)
        self.assertEqual(self._messages(self.s1, cid).status_code, 403)
        self.assertEqual(self._send(self.s1, cid).status_code, 403)
        self.assertNotIn(cid, self._ids(self.s1))
        self._send(self.teacher, cid)
        self.assertFalse(ConversationParticipant.objects.filter(conversation_id=cid, user=self.s1).exists())
        pause.delete()
        self.assertIn(cid, self._ids(self.s1))
        self.assertEqual(self._messages(self.s1, cid).status_code, 200)

    def test_removed_substitute_loses_the_group(self, _push):
        cid = self._open(self.sub).json()["id"]
        self.batch.substitute_teachers.remove(self.sub)
        self.assertEqual(self._messages(self.sub, cid).status_code, 403)
        self.assertNotIn(cid, self._ids(self.sub))

    def test_admin_in_a_group_stays(self, _push):
        cid = self._open(self.admin).json()["id"]
        self._send(self.teacher, cid)
        self.assertTrue(ConversationParticipant.objects.filter(conversation_id=cid, user=self.admin).exists())

    # ---- privacy between students ----
    def test_students_do_not_see_classmates_usernames_or_the_class_list(self, _push):
        cid = self._open(self.teacher).json()["id"]
        self._send(self.s2, cid)
        body = self._messages(self.s1, cid).content.decode()
        self.assertNotIn(self.s2.username, body)
        self.assertEqual(self._messages(self.s1, cid).json()["results"][0]["sender"]["username"], "Student")
        listing = self._as(self.s1).get(CONV).content.decode()
        self.assertNotIn(self.s2.username, listing)
        # The teacher still sees who wrote.
        self.assertIn(self.s2.username, self._messages(self.teacher, cid).content.decode())

    # ---- one to one ----
    def test_batch_teachers_and_students_can_message_each_other(self, _push):
        for a, b in ((self.teacher, self.s1), (self.sub, self.s2), (self.mentor, self.s1), (self.s2, self.teacher)):
            resp = self._as(a).post(CONV, {"conversation_type": "DIRECT", "recipient_id": b.id}, format="json")
            self.assertIn(resp.status_code, (200, 201), resp.content)
        for a, b in ((self.other, self.s1), (self.s1, self.s2), (self.outsider, self.teacher)):
            resp = self._as(a).post(CONV, {"conversation_type": "DIRECT", "recipient_id": b.id}, format="json")
            self.assertEqual(resp.status_code, 400)

    def test_contacts_list_follows_batches(self, _push):
        def contacts(user):
            return {r["id"] for r in self._as(user).get("/api/chat/recipients/").json()}

        for t in (self.teacher, self.sub, self.mentor):
            self.assertEqual(contacts(t), {self.s1.id, self.s2.id})
        self.assertEqual(contacts(self.other), {self.outsider.id})
        self.assertEqual(contacts(self.s1), {self.teacher.id, self.sub.id, self.mentor.id})

    def test_teacher_can_start_more_than_ten_chats_an_hour(self, _push):
        for _ in range(12):
            self.assertIn(self._open(self.teacher).status_code, (200, 201))

    # ---- groups list ----
    def test_groups_list(self, _push):
        self._batch(self._course("Empty"), self.teacher, [])
        solo = self._batch(self._course("Solo"), self.teacher, [self.s1], batch_type="ONE_TO_ONE")
        rows = {r["batch_id"]: r for r in self._as(self.teacher).get("/api/chat/groups/").json()}
        self.assertEqual(set(rows), {self.batch.id, solo.id})
        self.assertEqual(rows[self.batch.id]["student_count"], 2)
        self.assertIsNone(rows[self.batch.id]["conversation_id"])
        self.assertFalse(rows[solo.id]["is_group"])
        cid = self._open(self.teacher).json()["id"]
        rows = {r["batch_id"]: r for r in self._as(self.sub).get("/api/chat/groups/").json()}
        self.assertEqual(rows[self.batch.id]["conversation_id"], cid)
        self.assertEqual(self._as(self.s1).get("/api/chat/groups/").json(), [])

    def test_two_batches_of_a_course_are_told_apart(self, _push):
        second = self._batch(self.course, self.teacher, [self.outsider])
        labels = {r["batch_id"]: r["label"] for r in self._as(self.teacher).get("/api/chat/groups/").json()}
        self.assertEqual(labels[second.id], f"G 183 CMS - Batch #{second.id}")

    def test_ordinary_direct_chat_is_untouched_by_sync(self, _push):
        conv = Conversation.objects.create(conversation_type=ConversationType.DIRECT)
        for u in (self.s1, self.other):
            ConversationParticipant.objects.create(conversation=conv, user=u)
        self.assertIn(str(conv.id), self._ids(self.s1))
        self.assertEqual(self._messages(self.s1, conv.id).status_code, 200)

    # ---- extra batches of the same class ----
    def test_accidental_extra_batch_is_not_a_second_group(self, _push):
        same = self._batch(self.course, self.teacher, [self.s1, self.s2])
        part = self._batch(self.course, self.teacher, [self.s2])
        rows = self._as(self.teacher).get("/api/chat/groups/").json()
        self.assertEqual([r["batch_id"] for r in rows], [self.batch.id])
        self.assertEqual(rows[0]["label"], "G 183 CMS")
        # Another teacher's batch in the course is a different class and stays separate.
        theirs = self._batch(self.course, self.other, [self.s1])
        other_rows = {r["batch_id"] for r in self._as(self.other).get("/api/chat/groups/").json()}
        self.assertEqual(other_rows, {self.other_batch.id, theirs.id})
        # Already opened groups are always listed.
        self._open(self.teacher, part)
        rows = {r["batch_id"]: r for r in self._as(self.teacher).get("/api/chat/groups/").json()}
        self.assertEqual(set(rows), {self.batch.id, part.id})
        self.assertNotIn(same.id, rows)

    def test_fuller_batch_wins_over_an_older_smaller_one(self, _push):
        small = self._batch(self._course("Duo"), self.teacher, [self.s1])
        full = self._batch(small.course, self.teacher, [self.s1, self.s2])
        ids = {r["batch_id"] for r in self._as(self.teacher).get("/api/chat/groups/").json()}
        self.assertIn(full.id, ids)
        self.assertNotIn(small.id, ids)

    def test_second_group_of_a_course_gets_its_own_name(self, _push):
        self.assertEqual(self._open(self.teacher).json()["title"], "G 183 CMS")
        second = self._batch(self.course, self.other, [self.outsider])
        self.assertEqual(self._open(self.other, second).json()["title"], f"G 183 CMS - Batch #{second.id}")

    def test_paused_students_are_not_counted(self, _push):
        self._pause(self.s1)
        row = self._as(self.teacher).get("/api/chat/groups/").json()[0]
        self.assertEqual(row["student_count"], 1)

    # ---- unread counts and speed ----
    def test_unread_counts(self, _push):
        cid = self._open(self.teacher).json()["id"]
        self._send(self.teacher, cid)
        self._send(self.s1, cid)
        direct = self._as(self.teacher).post(
            CONV, {"conversation_type": "DIRECT", "recipient_id": self.s2.id}, format="json").json()["id"]
        self._send(self.teacher, direct)

        def unread(user):
            rows = {c["id"]: c["unread_count"] for c in self._as(user).get(CONV).json()}
            total = self._as(user).get(f"{CONV}unread-count/").json()["total_unread_count"]
            self.assertEqual(sum(rows.values()), total)
            return rows

        # s2 wrote nothing: both group messages and the direct one are unread.
        self.assertEqual(unread(self.s2), {cid: 2, direct: 1})
        # s1 read the group up to their own message; the teacher has s1's message left.
        self.assertEqual(unread(self.s1), {cid: 0})
        self.assertEqual(unread(self.teacher), {cid: 1, direct: 0})
        self.assertEqual(self._as(self.s2).post(f"{CONV}{cid}/read/").status_code, 200)
        self.assertEqual(unread(self.s2), {cid: 0, direct: 1})
        Message.objects.filter(conversation_id=direct).update(is_deleted=True)
        self.assertEqual(unread(self.s2), {cid: 0, direct: 0})

    def test_list_does_not_slow_down_with_more_groups(self, _push):
        def queries():
            self._as(self.teacher).get(CONV)
            with CaptureQueriesContext(connection) as ctx:
                self.client.get(CONV)
            return len(ctx)

        self._open(self.teacher)
        before = queries()
        for i in range(5):
            self._open(self.teacher, self._batch(self._course(f"More {i}"), self.teacher, [self.s1, self.s2]))
        self.assertEqual(len(self._ids(self.teacher)), 6)
        self.assertEqual(queries(), before)

    def test_list_does_not_send_the_whole_class(self, _push):
        self._open(self.teacher)
        row = self._as(self.teacher).get(CONV).json()[0]
        names = {p["user"]["username"] for p in row["participants"]}
        self.assertEqual(names, {"cg_teacher", "cg_sub", "cg_mentor"})

    # ---- phone notification ----
    def test_notification_never_shows_a_students_username(self, _push):
        cid = self._open(self.teacher).json()["id"]
        DeviceToken.objects.create(user=self.s1, token="ExponentPushToken[x]", is_active=True)
        mid = self._send(self.s2, cid).json()["id"]
        with patch("chat.tasks.send_expo_push_messages", return_value=[{"status": "ok"}]) as send:
            send_chat_push_notification(mid)
        self.assertEqual(send.call_args[0][0][0]["title"], "Student (G 183 CMS)")
