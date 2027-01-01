"""Admin Daily Check -- see services/daily_followup.py."""
from datetime import date, timedelta

from django.utils import timezone
from rest_framework import status
from rest_framework.response import Response
from rest_framework.views import APIView

from users.permissions import IsSuperAdminOrAdmin

from .services import daily_followup as svc


class AdminDailyCheckView(APIView):
    """
    GET /api/courses/admin/daily-check/?date=YYYY-MM-DD (India date, default today)
    Classes of that day with teacher attendance / class report / recording
    status and each finished class's students, plus per-teacher totals and the
    last 7 days. Read-only.
    """
    permission_classes = [IsSuperAdminOrAdmin]

    def get(self, request):
        now = timezone.now()
        today = now.astimezone(svc.DAY_TZ).date()
        raw = (request.query_params.get("date") or "").strip()
        if raw:
            try:
                day = date.fromisoformat(raw)
            except ValueError:
                return Response({"detail": "date must be YYYY-MM-DD."}, status=status.HTTP_400_BAD_REQUEST)
        else:
            day = today
        if day > today + timedelta(days=60) or day < date(2020, 1, 1):
            return Response({"detail": "Pick a date between 2020 and 60 days from now."}, status=status.HTTP_400_BAD_REQUEST)
        data = svc.build_day(day, now)
        data["today"] = today.isoformat()
        return Response(data)
