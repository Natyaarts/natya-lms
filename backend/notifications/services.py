import logging

from django.db import IntegrityError, transaction
from .models import Notification

logger = logging.getLogger(__name__)

class NotificationService:
    @staticmethod
    def create_notification(recipient, title, body, notification_type, action_url="", idempotency_key=None):
        """
        Creates a notification safely, preventing duplicate creations using the idempotency_key.
        Guarantees concurrency-safety by wrapping the database write in an atomic block and
        handling IntegrityErrors safely.

        Returns:
            (notification_instance, created_boolean)
        """
        if idempotency_key:
            try:
                with transaction.atomic():
                    notification = Notification.objects.create(
                        recipient=recipient,
                        title=title,
                        body=body,
                        notification_type=notification_type,
                        action_url=action_url,
                        idempotency_key=idempotency_key
                    )
                NotificationService._schedule_push_delivery(notification)
                return notification, True
            except IntegrityError as e:
                # IntegrityError was raised. Let's check if the idempotency_key already exists.
                try:
                    notification = Notification.objects.get(idempotency_key=idempotency_key)
                    return notification, False
                except Notification.DoesNotExist:
                    # The IntegrityError was caused by a different constraint. Raise it.
                    raise e
        else:
            notification = Notification.objects.create(
                recipient=recipient,
                title=title,
                body=body,
                notification_type=notification_type,
                action_url=action_url
            )
            NotificationService._schedule_push_delivery(notification)
            return notification, True

    @staticmethod
    def _schedule_push_delivery(notification):
        """
        Push delivery gap fix. Enqueues the Celery push-delivery task for
        this notification -- ONLY called for a genuinely newly-created
        row (never for an idempotent duplicate hit, which represents an
        already-notified event and must never re-push).

        Deferred via transaction.on_commit so the Celery worker never
        races ahead of the Notification row actually being committed and
        visible (works correctly whether or not the caller wrapped this
        in its own transaction.atomic() -- if there is none, on_commit
        fires immediately, which is exactly Django's documented
        behavior). Both the registration of the callback AND the body of
        the callback itself are wrapped in try/except: creating a
        Notification must never fail, and never raise back into the
        caller's request/task, merely because push delivery (or even
        enqueueing it) fails -- Celery/Redis being unreachable must be no
        different from Expo itself being unreachable, from the point of
        view of "did the Notification get created."
        """
        def _enqueue():
            try:
                from .tasks import send_push_notification_for_notification
                send_push_notification_for_notification.delay(notification.id)
            except Exception:
                logger.exception(f"Push delivery: failed to enqueue Celery task for notification {notification.id}")

        try:
            transaction.on_commit(_enqueue)
        except Exception:
            logger.exception(f"Push delivery: failed to register on_commit callback for notification {notification.id}")

    @staticmethod
    def trigger_payment_success(purchase, previous_status):
        """
        Triggers payment success notification if the purchase status transitions to SUCCESS.
        """
        if previous_status != 'SUCCESS':
            import logging
            logger = logging.getLogger(__name__)

            def send_notification():
                try:
                    NotificationService.create_notification(
                        recipient=purchase.user,
                        title="Payment successful",
                        body=f"Your payment of ₹{purchase.amount} for {purchase.course.title} was completed successfully.",
                        notification_type="PAYMENT",
                        action_url="/dashboard",
                        idempotency_key=f"payment:{purchase.id}:success"
                    )
                except Exception as e:
                    logger.error(f"Failed to create payment success notification for purchase {purchase.id}: {str(e)}", exc_info=True)

            connection = transaction.get_connection()
            if connection.in_atomic_block:
                transaction.on_commit(send_notification)
            else:
                send_notification()

    @staticmethod
    def trigger_order_payment_success(order, previous_status):
        """
        Phase 3.3 sibling of trigger_payment_success() for the new Order
        model -- same transition-guard/on_commit/idempotency-key shape,
        same reused "PAYMENT" notification_type (no new type added, per
        the Phase 3.3 brief). Per-course "You're enrolled!" notifications
        are NOT duplicated here -- those already fire automatically from
        the existing Enrollment post_save signal (notifications/signals.py)
        for every Enrollment created during order fulfillment, whether it
        came from a single course item or every course inside a bundle.
        """
        if previous_status != 'PAID':
            import logging
            logger = logging.getLogger(__name__)

            def send_notification():
                try:
                    NotificationService.create_notification(
                        recipient=order.user,
                        title="Payment successful",
                        body=f"Your payment of ₹{order.total_amount} for order {order.order_number} was completed successfully.",
                        notification_type="PAYMENT",
                        action_url="/dashboard",
                        idempotency_key=f"order:{order.id}:success"
                    )
                except Exception as e:
                    logger.error(f"Failed to create payment success notification for order {order.id}: {str(e)}", exc_info=True)

            connection = transaction.get_connection()
            if connection.in_atomic_block:
                transaction.on_commit(send_notification)
            else:
                send_notification()

class InteraktTransientError(Exception):
    """Raised on transient HTTP 429/5xx/network errors from Interakt."""
    pass


class InteraktPermanentError(Exception):
    """Raised on non-retryable 4xx errors or unsafe payload errors from Interakt."""
    pass


class InteraktWhatsAppService:
    INTERAKT_API_URL = "https://api.interakt.ai/v1/public/message/"

    @staticmethod
    def _contains_forbidden_zoom_url(values) -> bool:
        if not values:
            return False
        items = values.values() if isinstance(values, dict) else values
        for v in items:
            if isinstance(v, (list, tuple)):
                if InteraktWhatsAppService._contains_forbidden_zoom_url(v):
                    return True
            else:
                text = str(v or "").lower()
                if "zoom.us" in text or "zak=" in text:
                    return True
        return False

    @classmethod
    def send_template(cls, phone_number: str, template_name: str, body_values: list,
                      button_values: dict = None, language_code: str = "en"):
        import os
        import requests
        import logging
        from django.conf import settings

        logger = logging.getLogger(__name__)
        if cls._contains_forbidden_zoom_url(body_values) or cls._contains_forbidden_zoom_url(button_values):
            raise InteraktPermanentError("Refusing to send raw Zoom URL or ZAK token in WhatsApp template.")

        clean_phone = (phone_number or "").replace(" ", "").replace("-", "").strip().lstrip("+")
        if not clean_phone:
            raise InteraktPermanentError("Missing recipient phone number.")

        is_staging = getattr(settings, "IS_STAGING", False)
        allow_staging_whatsapp = getattr(settings, "ENABLE_STAGING_WHATSAPP", False) or (
            os.environ.get("ENABLE_STAGING_WHATSAPP", "False").lower() in ("true", "1", "yes")
        )
        if is_staging and not allow_staging_whatsapp:
            logger.info("Staging mode: suppressing outbound Interakt template=%s to %s", template_name, clean_phone[-4:])
            return {"status": "STAGING_SUPPRESSED", "message_id": ""}

        interakt_key = getattr(settings, "INTERAKT_SECRET_KEY", "") or ""
        if getattr(settings, "DEBUG", False) and not interakt_key:
            logger.info("DEBUG mode without INTERAKT_SECRET_KEY: suppressing template=%s to %s", template_name, clean_phone[-4:])
            return {"status": "DEV_SUPPRESSED", "message_id": ""}
        if not interakt_key:
            raise InteraktPermanentError("INTERAKT_SECRET_KEY is not configured.")

        payload = {
            "fullPhoneNumber": clean_phone,
            "type": "Template",
            "template": {
                "name": template_name,
                "languageCode": language_code,
                "bodyValues": [str(v) for v in (body_values or [])],
            },
        }
        if button_values:
            payload["template"]["buttonValues"] = button_values

        headers = {
            "Authorization": f"Basic {interakt_key}",
            "Content-Type": "application/json",
        }
        try:
            resp = requests.post(cls.INTERAKT_API_URL, json=payload, headers=headers, timeout=10)
        except requests.RequestException as exc:
            raise InteraktTransientError(f"Interakt network error: {exc}") from exc

        if resp.status_code in (200, 201, 202):
            data = {}
            try:
                data = resp.json() if hasattr(resp, "json") else {}
            except Exception:
                data = {}
            msg_id = str(data.get("id") or data.get("messageId") or "")
            return {"status": "SENT", "message_id": msg_id}

        if resp.status_code == 429 or 500 <= resp.status_code < 600:
            raise InteraktTransientError(f"Interakt transient HTTP {resp.status_code}")
        raise InteraktPermanentError(f"Interakt rejected HTTP {resp.status_code}")


class LiveClassNotificationService:
    @staticmethod
    def build_student_join_url(live_class_id: int) -> str:
        from django.conf import settings
        base = getattr(settings, "FRONTEND_BASE_URL", "https://academy.natyaarts.com").rstrip("/")
        return f"{base}/live-classes/join/{live_class_id}"

    @staticmethod
    def _has_ready_join_link(live_class) -> bool:
        from courses.models import LiveClass
        if live_class.meeting_provider == LiveClass.MeetingProvider.ZOOM:
            return bool((live_class.zoom_meeting_id or "").strip() and (live_class.meeting_url or "").strip())
        return True

    @staticmethod
    def _enqueue_whatsapp(student, live_class, event_type: str, template_name: str,
                          body_values: list, button_values: dict, idempotency_key: str):
        if not getattr(student, "whatsapp_opt_in", False):
            return
        if not (getattr(student, "phone_number", None) or "").strip():
            return
        from notifications.tasks import send_live_class_whatsapp_task
        send_live_class_whatsapp_task.delay(
            recipient_id=student.id,
            live_class_id=live_class.id,
            event_type=event_type,
            template_name=template_name,
            body_values=body_values,
            button_values=button_values,
            idempotency_key=idempotency_key,
        )

    @staticmethod
    def _get_assigned_students(live_class):
        from courses.models import LiveBatchStudent, Enrollment
        from courses.services.course_pause import without_paused_students
        if live_class.batch_id:
            return without_paused_students([
                lbs.student for lbs in LiveBatchStudent.objects.filter(
                    batch=live_class.batch,
                    student__is_active=True
                ).select_related('student')
            ], live_class)
        if live_class.course_id:
            return without_paused_students([
                enr.user for enr in Enrollment.objects.filter(
                    course=live_class.course,
                    user__is_active=True,
                ).select_related('user')
            ], live_class)
        return []

    @staticmethod
    def notify_scheduled(live_class, send_whatsapp=True):
        # send_whatsapp=False: in-app notice only (later occurrences of a recurring series, so
        # creating a 52-week series sends one WhatsApp, not 52; each class still gets its own
        # Join-button WhatsApp shortly before it starts -- notify_starting_soon).
        from .models import NotificationType
        from django.conf import settings
        import logging
        logger = logging.getLogger(__name__)

        if not LiveClassNotificationService._has_ready_join_link(live_class):
            logger.info(
                "Skipping scheduled notifications for LiveClass #%s: Zoom meeting URL is not yet provisioned.",
                live_class.id,
            )
            return

        from .class_time import class_time_for
        students = LiveClassNotificationService._get_assigned_students(live_class)
        template_name = getattr(settings, "INTERAKT_LIVE_SCHEDULED_TEMPLATE", "live_class_scheduled_v1")

        for student in students:
            # In the student's own time zone (from their phone's country), e.g. "... 6:00 PM IST".
            when_str = class_time_for(student, live_class.scheduled_start)
            try:
                NotificationService.create_notification(
                    recipient=student,
                    title=f"Live Class Scheduled: {live_class.title}",
                    body=f"A new live class has been scheduled for {live_class.course.title} on {when_str}.",
                    notification_type=NotificationType.LIVE_CLASS,
                    action_url=f"/live-classes/join/{live_class.id}",
                    idempotency_key=f"liveclass:{live_class.id}:scheduled:{student.id}"
                )
            except Exception as e:
                logger.error(f"Failed to create scheduled notification for student {student.id}, class {live_class.id}: {str(e)}", exc_info=True)
            if not send_whatsapp:
                continue
            try:
                student_name = f"{student.first_name} {student.last_name}".strip() or student.username
                LiveClassNotificationService._enqueue_whatsapp(
                    student=student,
                    live_class=live_class,
                    event_type="SCHEDULED",
                    template_name=template_name,
                    body_values=[student_name, live_class.course.title, live_class.title, when_str],
                    button_values={"0": [str(live_class.id)]},
                    idempotency_key=f"wa:liveclass:{live_class.id}:scheduled:{student.id}",
                )
            except Exception as e:
                logger.error(f"Failed to enqueue scheduled WhatsApp for student {student.id}, class {live_class.id}: {str(e)}", exc_info=True)

    @staticmethod
    def notify_starting_soon(live_class, now=None):
        """
        WhatsApp with the Join button to each student shortly before the class, in their own
        time zone. Run every few minutes by celery beat (notifications.tasks.
        send_class_starting_whatsapp), so it covers every class, including weekly series
        created long ago. One message per student per class time: the delivery log's unique
        key is claimed before the task is queued, so overlapping runs never send twice.
        Skipped for a student who got a WhatsApp about this class in the last two hours
        (a class created or moved at the last minute). Returns how many were queued.
        """
        from datetime import timedelta
        from django.conf import settings
        from django.utils import timezone
        import logging
        from .class_time import class_time_for
        from .models import WhatsAppDeliveryLog
        logger = logging.getLogger(__name__)

        if not LiveClassNotificationService._has_ready_join_link(live_class):
            return 0
        now = now or timezone.now()
        template_name = getattr(settings, "INTERAKT_LIVE_REMINDER_TEMPLATE", "live_class_scheduled_v1")
        start_ts = int(live_class.scheduled_start.timestamp())
        just_messaged = set(
            WhatsAppDeliveryLog.objects.filter(
                live_class_id=live_class.id,
                event_type__in=("SCHEDULED", "RESCHEDULED"),
                status__in=(WhatsAppDeliveryLog.Status.PENDING, WhatsAppDeliveryLog.Status.SENT),
                created_at__gte=now - timedelta(hours=2),
            ).values_list("recipient_id", flat=True)
        )

        queued = 0
        for student in LiveClassNotificationService._get_assigned_students(live_class):
            if student.id in just_messaged:
                continue
            if not getattr(student, "whatsapp_opt_in", False) or not (student.phone_number or "").strip():
                continue
            key = f"wa:liveclass:{live_class.id}:reminder:{start_ts}:{student.id}"
            _, claimed = WhatsAppDeliveryLog.objects.get_or_create(
                idempotency_key=key,
                defaults={
                    "recipient_id": student.id,
                    "live_class_id": live_class.id,
                    "event_type": "REMINDER",
                    "template_name": template_name,
                    "status": WhatsAppDeliveryLog.Status.PENDING,
                },
            )
            if not claimed:
                continue
            student_name = f"{student.first_name} {student.last_name}".strip() or student.username
            try:
                LiveClassNotificationService._enqueue_whatsapp(
                    student=student,
                    live_class=live_class,
                    event_type="REMINDER",
                    template_name=template_name,
                    body_values=[student_name, live_class.course.title, live_class.title,
                                 class_time_for(student, live_class.scheduled_start)],
                    button_values={"0": [str(live_class.id)]},
                    idempotency_key=key,
                )
                queued += 1
            except Exception as e:
                # Could not queue (broker down): release the claim so the next run tries again.
                WhatsAppDeliveryLog.objects.filter(
                    idempotency_key=key, status=WhatsAppDeliveryLog.Status.PENDING, attempts=0
                ).delete()
                logger.error(f"Failed to enqueue class-starting WhatsApp for student {student.id}, class {live_class.id}: {str(e)}", exc_info=True)
        return queued

    @staticmethod
    def notify_rescheduled(live_class, old_scheduled_start):
        from .models import NotificationType
        from django.conf import settings
        import logging
        logger = logging.getLogger(__name__)

        if live_class.scheduled_start == old_scheduled_start:
            return
        if not LiveClassNotificationService._has_ready_join_link(live_class):
            logger.info(
                "Skipping rescheduled WhatsApp notifications for LiveClass #%s: Zoom meeting URL is not yet provisioned.",
                live_class.id,
            )
            return

        students = LiveClassNotificationService._get_assigned_students(live_class)
        new_timestamp = int(live_class.scheduled_start.timestamp())
        from .class_time import class_time_for
        join_url = LiveClassNotificationService.build_student_join_url(live_class.id)
        template_name = getattr(settings, "INTERAKT_LIVE_RESCHEDULED_TEMPLATE", "live_class_rescheduled_v1")

        for student in students:
            old_str = class_time_for(student, old_scheduled_start)
            new_str = class_time_for(student, live_class.scheduled_start)
            try:
                NotificationService.create_notification(
                    recipient=student,
                    title=f"Live Class Rescheduled: {live_class.title}",
                    body=f"The live class for {live_class.course.title} has been rescheduled from {old_str} to {new_str}.",
                    notification_type=NotificationType.LIVE_CLASS,
                    action_url=f"/live-classes/join/{live_class.id}",
                    idempotency_key=f"liveclass:{live_class.id}:rescheduled:{new_timestamp}:{student.id}"
                )
            except Exception as e:
                logger.error(f"Failed to create rescheduled notification for student {student.id}, class {live_class.id}: {str(e)}", exc_info=True)
            try:
                student_name = f"{student.first_name} {student.last_name}".strip() or student.username
                LiveClassNotificationService._enqueue_whatsapp(
                    student=student,
                    live_class=live_class,
                    event_type="RESCHEDULED",
                    template_name=template_name,
                    body_values=[student_name, live_class.course.title, live_class.title, old_str, new_str, join_url],
                    button_values={"0": [f"live-classes/join/{live_class.id}"]},
                    idempotency_key=f"wa:liveclass:{live_class.id}:rescheduled:{new_timestamp}:{student.id}",
                )
            except Exception as e:
                logger.error(f"Failed to enqueue rescheduled WhatsApp for student {student.id}, class {live_class.id}: {str(e)}", exc_info=True)

    @staticmethod
    def notify_cancelled(live_class, send_whatsapp=True):
        from .models import NotificationType
        from django.conf import settings
        import logging
        logger = logging.getLogger(__name__)

        from .class_time import class_time_for
        students = LiveClassNotificationService._get_assigned_students(live_class)
        template_name = getattr(settings, "INTERAKT_LIVE_CANCELLED_TEMPLATE", "live_class_cancelled_v1")

        for student in students:
            when_str = class_time_for(student, live_class.scheduled_start)
            try:
                NotificationService.create_notification(
                    recipient=student,
                    title=f"Live Class Cancelled: {live_class.title}",
                    body=f"The live class for {live_class.course.title} scheduled on {when_str} has been cancelled.",
                    notification_type=NotificationType.LIVE_CLASS,
                    action_url="/live-classes",
                    idempotency_key=f"liveclass:{live_class.id}:cancelled:{student.id}"
                )
            except Exception as e:
                logger.error(f"Failed to create cancelled notification for student {student.id}, class {live_class.id}: {str(e)}", exc_info=True)
            if not send_whatsapp:
                continue
            try:
                student_name = f"{student.first_name} {student.last_name}".strip() or student.username
                LiveClassNotificationService._enqueue_whatsapp(
                    student=student,
                    live_class=live_class,
                    event_type="CANCELLED",
                    template_name=template_name,
                    body_values=[student_name, live_class.course.title, live_class.title, when_str],
                    button_values=None,
                    idempotency_key=f"wa:liveclass:{live_class.id}:cancelled:{student.id}",
                )
            except Exception as e:
                logger.error(f"Failed to enqueue cancelled WhatsApp for student {student.id}, class {live_class.id}: {str(e)}", exc_info=True)

class CourseAccessNotificationService:
    """
    Tells a student when an admin suspends (the "Access" switch, CourseAccessPause) or
    restores their access to a course: an in-app notice and a WhatsApp (Interakt
    templates INTERAKT_ACCESS_SUSPENDED_TEMPLATE / INTERAKT_ACCESS_RESUMED_TEMPLATE,
    variables {{1}} student name, {{2}} course title, no button). One message per
    pause record, so switching it off and on again tells the student each time.
    """

    @staticmethod
    def notify(pause, resumed=False):
        from django.conf import settings
        import logging
        from .models import NotificationType
        logger = logging.getLogger(__name__)

        student, course = pause.student, pause.course
        event = "resumed" if resumed else "suspended"
        if resumed:
            title = f"Course access restored: {course.title}"
            body = (f"Your access to {course.title} is active again. "
                    f"You can join your classes and watch your lessons as before.")
            template_name = getattr(settings, "INTERAKT_ACCESS_RESUMED_TEMPLATE", "course_access_resumed_v1")
            action_url = f"/my-courses/{course.id}"
        else:
            title = f"Course suspended: {course.title}"
            body = f"Your access to {course.title} has been suspended. Please contact your mentor."
            template_name = getattr(settings, "INTERAKT_ACCESS_SUSPENDED_TEMPLATE", "course_access_suspended_v1")
            action_url = ""
        try:
            NotificationService.create_notification(
                recipient=student,
                title=title,
                body=body,
                notification_type=NotificationType.COURSE_UPDATE,
                action_url=action_url,
                idempotency_key=f"access:{event}:{pause.id}",
            )
        except Exception as e:
            logger.error(f"Failed to create access-{event} notice for student {student.id}, course {course.id}: {e}", exc_info=True)

        if not getattr(student, "whatsapp_opt_in", False) or not (student.phone_number or "").strip():
            return
        student_name = f"{student.first_name} {student.last_name}".strip() or student.username
        try:
            from notifications.tasks import send_live_class_whatsapp_task
            send_live_class_whatsapp_task.delay(
                recipient_id=student.id,
                live_class_id=None,
                event_type=f"ACCESS_{event.upper()}",
                template_name=template_name,
                body_values=[student_name, course.title],
                button_values=None,
                idempotency_key=f"wa:access:{event}:{pause.id}",
            )
        except Exception as e:
            logger.error(f"Failed to enqueue access-{event} WhatsApp for student {student.id}, course {course.id}: {e}", exc_info=True)
