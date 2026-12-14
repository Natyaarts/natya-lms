"""
WhatsApp live-class notifications on for everyone (owner's decision, 2026-12-14).

Until now the opt-in was off by default and nothing ever switched it on, so no student
received a class WhatsApp. New users now default to on, and every existing user who
is off is switched on (timestamped). Reversing only restores the old default; it
cannot know who had been off before, so it leaves the values as they are.
"""
from django.db import migrations, models
from django.utils import timezone


def switch_on(apps, schema_editor):
    User = apps.get_model("users", "User")
    User.objects.filter(whatsapp_opt_in=False).update(
        whatsapp_opt_in=True, whatsapp_opt_in_updated_at=timezone.now()
    )


class Migration(migrations.Migration):

    dependencies = [
        ("users", "0013_phone_e164_max_length"),
    ]

    operations = [
        migrations.AlterField(
            model_name="user",
            name="whatsapp_opt_in",
            field=models.BooleanField(
                default=True,
                help_text="Send this user WhatsApp live class notifications (scheduled, rescheduled, cancelled).",
            ),
        ),
        migrations.RunPython(switch_on, migrations.RunPython.noop),
    ]
