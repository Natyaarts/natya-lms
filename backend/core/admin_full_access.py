"""
Django admin: full access for the super admin.

Imported from core/urls.py, after every app's admin.py has registered its
models, so it can:

1. Register every project model that has no admin page yet, with a plain
   generic page (search, filters, raw-id pickers for foreign keys so a
   3,000-user dropdown is never rendered).
2. Unlock add / change / delete for SUPERUSERS on admin pages that were
   locked read-only. Everyone else keeps the page's original rules.

Deliberate exceptions:
- AdminAuditLog and Django's own admin LogEntry stay read-only for everyone:
  they are the record of who changed or deleted what, so they must not be
  editable or deletable from the same screen.
- Secret stores (Zoom webhook secret tokens, approver secret hashes) are not
  shown at all.

Every add / change / delete made in Django admin is written to Django's
LogEntry (who, when, which object); it is listed read-only under
"Administration > Admin actions log".
"""
import os

from django.apps import apps
from django.conf import settings
from django.contrib import admin
from django.contrib.admin.models import LogEntry
from django.db import models

READ_ONLY_FOR_EVERYONE = {"users.AdminAuditLog", "admin.LogEntry"}
HIDDEN = {"courses.ZoomWebhookVault", "courses.ZoomApproverSecrets"}
SEARCHABLE = ("title", "name", "email", "username", "first_name", "last_name", "phone_number",
              "status", "source_class_id", "source_session_id", "s3_key", "zoom_meeting_id")
SENSITIVE_WORDS = ("secret", "token", "password", "api_key")


def _project_models():
    base = os.path.abspath(str(settings.BASE_DIR)).lower()
    for model in apps.get_models():
        module = __import__(model.__module__, fromlist=["__file__"])
        path = os.path.abspath(getattr(module, "__file__", "") or "").lower()
        if path.startswith(base):
            yield model


class GenericFullAdmin(admin.ModelAdmin):
    list_per_page = 50
    show_full_result_count = False

    def __init__(self, model, admin_site):
        fields = [f for f in model._meta.get_fields() if getattr(f, "concrete", False) and not f.auto_created or f.name == "id"]
        names = {f.name for f in fields}
        sensitive = [f.name for f in fields if any(w in f.name.lower() for w in SENSITIVE_WORDS)]
        self.exclude = sensitive or None
        simple = [f.name for f in fields
                  if not isinstance(f, (models.ManyToManyField, models.JSONField, models.TextField))
                  and f.name not in sensitive and getattr(f, "concrete", False)]
        self.list_display = tuple(["id"] + [n for n in simple if n != "id"][:6]) if "id" in names else ("__str__",)
        self.search_fields = tuple(n for n in SEARCHABLE if n in names and n not in sensitive)
        self.list_filter = tuple(f.name for f in fields
                                 if (isinstance(f, models.BooleanField) or (isinstance(f, models.CharField) and f.choices))
                                 and f.name not in sensitive)[:4]
        self.raw_id_fields = tuple(f.name for f in fields if isinstance(f, (models.ForeignKey, models.OneToOneField)))
        self.readonly_fields = tuple(f.name for f in fields if getattr(f, "auto_now", False) or getattr(f, "auto_now_add", False))
        super().__init__(model, admin_site)


class LogEntryReadOnlyAdmin(admin.ModelAdmin):
    list_display = ("action_time", "user", "content_type", "object_repr", "action_flag", "change_message")
    list_filter = ("action_flag", "content_type")
    search_fields = ("object_repr", "change_message", "user__username")
    date_hierarchy = "action_time"
    list_per_page = 50

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False


def _superuser_override(original):
    def check(request, *args, **kwargs):
        user = getattr(request, "user", None)
        if user is not None and user.is_active and user.is_superuser:
            return True
        return original(request, *args, **kwargs)
    return check


def apply():
    if not admin.site.is_registered(LogEntry):
        LogEntryReadOnlyAdmin.model = LogEntry
        admin.site.register(LogEntry, LogEntryReadOnlyAdmin)
        LogEntry._meta.verbose_name_plural = "Admin actions log"

    # Third-party tables worth managing that their own apps leave out of admin.
    extra = [m for m in (apps.get_model(*label.split(".")) for label in ("account.EmailConfirmation",)
                         if apps.is_installed("allauth.account"))]
    for model in list(_project_models()) + extra:
        label = model._meta.label
        if label in HIDDEN or model._meta.abstract or model._meta.proxy and admin.site.is_registered(model):
            continue
        if not admin.site.is_registered(model):
            admin.site.register(model, GenericFullAdmin)

    for model, model_admin in admin.site._registry.items():
        if model._meta.label in READ_ONLY_FOR_EVERYONE:
            continue
        for name in ("has_add_permission", "has_change_permission", "has_delete_permission"):
            setattr(model_admin, name, _superuser_override(getattr(model_admin, name)))
        # Pages that make every field read-only stay that way for non-superusers.
        original_readonly = model_admin.get_readonly_fields

        def get_readonly_fields(request, obj=None, _orig=original_readonly, _model=model):
            fields = _orig(request, obj)
            user = getattr(request, "user", None)
            if user is not None and user.is_superuser and obj is not None:
                editable = {f.name for f in _model._meta.concrete_fields
                            if f.editable and not getattr(f, "auto_now", False) and not getattr(f, "auto_now_add", False)}
                return tuple(f for f in fields if f not in editable)
            return fields
        model_admin.get_readonly_fields = get_readonly_fields


apply()
