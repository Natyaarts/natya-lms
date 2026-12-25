"""
Blocking and reporting (App Store Guideline 1.2: people must be able to report
content and block people who post it).

- Block: the blocker no longer sees the blocked person's chat messages or
  Natya TV comments, and neither can send the other a one-to-one message.
  The blocked person is not told. Anyone can be blocked (admins still see
  everything in Admin > Chat).
- Report: a chat message goes to Admin > Chat ("Reported"), a Natya TV
  comment to Admin > Natya TV. The team acts on reports within 24 hours.
"""
from django.contrib.auth import get_user_model
from django.db.models import Q
from django.http import Http404
from rest_framework import permissions, status
from rest_framework.response import Response
from rest_framework.views import APIView

from users.models import AdminAuditLog

from .groups import can_access_conversation
from .models import ConversationType, Message, MessageReport, UserBlock

User = get_user_model()


def blocked_ids(user):
    """Ids of the people `user` blocked."""
    if not (user and user.is_authenticated):
        return set()
    return set(UserBlock.objects.filter(blocker=user).values_list('blocked_id', flat=True))


def is_blocked_either_way(a, b):
    return UserBlock.objects.filter(Q(blocker=a, blocked=b) | Q(blocker=b, blocked=a)).exists()


def block(blocker, target):
    if target.pk == blocker.pk:
        raise ValueError("You cannot block yourself.")
    UserBlock.objects.get_or_create(blocker=blocker, blocked=target)


def unblock(blocker, target_id):
    UserBlock.objects.filter(blocker=blocker, blocked_id=target_id).delete()


def display_name(user):
    """First name and last initial: what other students see anyway."""
    first = (user.first_name or '').strip()
    last = (user.last_name or '').strip()
    if not first:
        return "Natya member"
    return f"{first} {last[0].upper()}." if last else first


def direct_partner(conversation, user):
    """The other person in a one-to-one chat, or None."""
    if conversation.conversation_type != ConversationType.DIRECT:
        return None
    other = conversation.participants.exclude(user=user).select_related('user').first()
    return other.user if other else None


# ---- API ----------------------------------------------------------------------

class BlockListView(APIView):
    """GET the people I blocked; POST {user_id} blocks someone."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        rows = UserBlock.objects.filter(blocker=request.user).select_related('blocked')
        return Response({'results': [
            {'user_id': b.blocked_id, 'name': display_name(b.blocked), 'blocked_at': b.created_at.isoformat()}
            for b in rows
        ]})

    def post(self, request):
        try:
            target = User.objects.get(pk=int(request.data.get('user_id')))
        except (TypeError, ValueError, User.DoesNotExist):
            return Response({'detail': "This person was not found."}, status=status.HTTP_404_NOT_FOUND)
        try:
            block(request.user, target)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=status.HTTP_400_BAD_REQUEST)
        return Response({'blocked': True, 'user_id': target.pk, 'name': display_name(target)},
                        status=status.HTTP_201_CREATED)


class BlockDetailView(APIView):
    """DELETE /api/chat/blocks/<user_id>/ -- unblock."""
    permission_classes = [permissions.IsAuthenticated]

    def delete(self, request, user_id):
        unblock(request.user, user_id)
        return Response(status=status.HTTP_204_NO_CONTENT)


class MessageReportView(APIView):
    """POST /api/chat/messages/<id>/report/ {reason?} -- flag a message for the admins."""
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, pk):
        message = Message.objects.filter(pk=pk, is_deleted=False).select_related('conversation').first()
        if message is None or not can_access_conversation(request.user, message.conversation):
            raise Http404
        if message.sender_id == request.user.id:
            return Response({'detail': "You cannot report your own message."}, status=status.HTTP_400_BAD_REQUEST)
        reason = str(request.data.get('reason') or '').strip()[:300]
        report, created = MessageReport.objects.get_or_create(
            message=message, reporter=request.user, defaults={'reason': reason},
        )
        if created:
            AdminAuditLog.record(
                actor=request.user, action='CHAT_MESSAGE_REPORTED', target_type='Message', target_id=str(message.id),
                description=f"User {request.user.id} reported a message in conversation {message.conversation_id}",
                metadata={'conversation_id': str(message.conversation_id), 'sender_id': message.sender_id, 'reason': reason},
            )
        return Response({'reported': True}, status=status.HTTP_201_CREATED)
