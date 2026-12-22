"""Closing a class (attendance + class report) -- see services/class_closeout.py."""
from django.shortcuts import get_object_or_404
from django.utils import timezone
from rest_framework import permissions, status
from rest_framework.response import Response
from rest_framework.views import APIView

from users.models import AdminAuditLog
from users.permissions import IsSuperAdminOrAdmin

from .models import ClassCloseout, LiveClass, LiveClassReport
from .services import class_closeout as svc


def _error(message, code=status.HTTP_400_BAD_REQUEST):
    return Response({"detail": message}, status=code)


class MyPendingCloseoutsView(APIView):
    """GET /api/courses/class-closeouts/pending/ -- the signed-in teacher's classes still to close."""
    permission_classes = [permissions.IsAuthenticated]

    def get(self, request):
        now = timezone.now()
        items = [svc.class_summary(lc, now) for lc in svc.pending_for(request.user, now)]
        return Response({
            "results": items,
            "overdue_count": sum(1 for i in items if i["overdue"]),
            "required_from": svc.required_from(),
        })


class ClassCloseoutView(APIView):
    """
    GET  /api/courses/class-closeouts/<class_id>/ -- students (prefilled) + saved report + state.
    POST same -- {"attendance": [{student, status, notes}], "report": {...}} closes the class.
    """
    permission_classes = [permissions.IsAuthenticated]

    def _class(self, request, class_id):
        lc = get_object_or_404(LiveClass.objects.select_related("course", "batch"), pk=class_id)
        if not svc.can_close(request.user, lc):
            return None, _error("Only the class teacher or an admin can close this class.", status.HTTP_403_FORBIDDEN)
        return lc, None

    def get(self, request, class_id):
        lc, err = self._class(request, class_id)
        if err:
            return err
        report = LiveClassReport.objects.filter(live_class=lc).first()
        co = ClassCloseout.objects.filter(live_class=lc).first()
        data = svc.class_summary(lc)
        data.update({
            "students": svc.roster(lc),
            "report": {f: getattr(report, f) for f in svc.REPORT_FIELDS} if report else None,
            "required": svc.requires_closeout(lc),
            "can_close_now": svc.class_end(lc) <= timezone.now() and lc.status != LiveClass.ClassStatus.CANCELLED,
            "not_held_reason": co.not_held_reason if co else "",
            "was_late": bool(co and co.was_late),
            # what a make-up class copies
            "batch_id": lc.batch_id,
            "duration_minutes": lc.duration_minutes,
            "meeting_provider": lc.meeting_provider,
            "meeting_url": lc.meeting_url if lc.meeting_provider != LiveClass.MeetingProvider.ZOOM else "",
            "description": lc.description,
        })
        return Response(data)

    def post(self, request, class_id):
        lc, err = self._class(request, class_id)
        if err:
            return err
        try:
            co = svc.submit(lc, request.user, request.data.get("attendance"), request.data.get("report"))
        except svc.CloseoutError as e:
            return _error(str(e))
        except PermissionError as e:
            return _error(str(e), status.HTTP_403_FORBIDDEN)
        return Response({"closed_at": co.closed_at, "was_late": co.was_late})


class ClassNotHeldView(APIView):
    """POST /api/courses/class-closeouts/<class_id>/not-held/ {"reason": "..."}"""
    permission_classes = [permissions.IsAuthenticated]

    def post(self, request, class_id):
        lc = get_object_or_404(LiveClass, pk=class_id)
        try:
            co = svc.mark_not_held(lc, request.user, request.data.get("reason"), makeup_class_id=request.data.get("makeup_class"))
        except svc.CloseoutError as e:
            return _error(str(e))
        except PermissionError as e:
            return _error(str(e), status.HTTP_403_FORBIDDEN)
        return Response({"closed_at": co.closed_at, "not_held": True, "makeup_class": co.makeup_class_id})


def _teacher_name(user):
    if not user:
        return ""
    return f"{user.first_name or ''} {user.last_name or ''}".strip() or user.username


class AdminCloseoutListView(APIView):
    """
    GET /api/courses/admin/class-closeouts/?show=open|overdue|not_held|late
    open (default): every class still to close; overdue: past the deadline;
    not_held: teacher said it did not happen; late: closed after the deadline.
    """
    permission_classes = [IsSuperAdminOrAdmin]

    def get(self, request):
        show = request.query_params.get("show", "open")
        now = timezone.now()
        rows = []
        if show in ("open", "overdue"):
            for lc in svc.open_classes(now):
                item = svc.class_summary(lc, now)
                if show == "overdue" and not item["overdue"]:
                    continue
                teacher_id = svc.responsible_teacher_id(lc)
                teacher = (lc.substitute_instructor if lc.substitute_instructor_id else lc.instructor) or (
                    lc.batch.instructor if lc.batch_id and lc.batch else None
                )
                item.update({"teacher_id": teacher_id, "teacher_name": _teacher_name(teacher)})
                rows.append(item)
            rows.sort(key=lambda r: r["scheduled_start"], reverse=True)
        elif show in ("not_held", "late"):
            qs = ClassCloseout.objects.filter(closed_at__isnull=False).select_related(
                "live_class__course", "live_class__batch", "teacher",
            )
            qs = qs.filter(not_held=True) if show == "not_held" else qs.filter(was_late=True)
            for co in qs.order_by("-live_class__scheduled_start")[:300]:
                item = svc.class_summary(co.live_class, now)
                item.update({
                    "teacher_id": co.teacher_id, "teacher_name": _teacher_name(co.teacher),
                    "not_held_reason": co.not_held_reason, "attendance_changes": co.attendance_changes,
                })
                rows.append(item)
        else:
            return _error("show must be open, overdue, not_held or late.")
        return Response({"results": rows[:300], "count": len(rows), "required_from": svc.required_from()})


class AdminCloseoutActionView(APIView):
    """POST /api/courses/admin/class-closeouts/<class_id>/<excuse|reopen>/"""
    permission_classes = [IsSuperAdminOrAdmin]

    def post(self, request, class_id, action):
        lc = get_object_or_404(LiveClass, pk=class_id)
        if action == "excuse":
            try:
                svc.excuse(lc, request.user, request.data.get("reason"))
            except svc.CloseoutError as e:
                return _error(str(e))
            AdminAuditLog.record(
                actor=request.user, action="CLASS_CLOSEOUT_EXCUSED", target_type="LiveClass", target_id=lc.id,
                description=f"Class {lc.id} excused from closing: {request.data.get('reason', '')[:200]}",
            )
        elif action == "reopen":
            svc.reopen(lc)
            AdminAuditLog.record(
                actor=request.user, action="CLASS_CLOSEOUT_REOPENED", target_type="LiveClass", target_id=lc.id,
                description=f"Class {lc.id} reopened for the teacher to close again",
            )
        else:
            return _error("Unknown action.", status.HTTP_404_NOT_FOUND)
        return Response({"ok": True})
