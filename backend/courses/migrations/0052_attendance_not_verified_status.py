import django.core.validators
from django.db import migrations, models


class Migration(migrations.Migration):
    """
    Adds the NOT_VERIFIED attendance status (not enough evidence to decide) and
    makes it the model default instead of ABSENT, so a record created without
    a decision is never an absence.

    Django keeps choices, Python-side defaults and help text out of the
    database: this migration emits no SQL and does not read or change any
    existing attendance record.
    """

    dependencies = [
        ('courses', '0051_class_closeout'),
    ]

    operations = [
        migrations.AlterField(
            model_name='attendance',
            name='status',
            field=models.CharField(
                choices=[
                    ('PRESENT', 'Present'),
                    ('ABSENT', 'Absent'),
                    ('LATE', 'Late'),
                    ('EXCUSED', 'Excused'),
                    ('NOT_VERIFIED', 'Not verified'),
                ],
                default='NOT_VERIFIED',
                max_length=20,
            ),
        ),
        migrations.AlterField(
            model_name='attendanceconfiguration',
            name='finalize_after_minutes',
            field=models.PositiveSmallIntegerField(
                default=15,
                db_default=15,
                help_text=(
                    "Minutes to wait after the Zoom meeting ended before attendance is finalized. "
                    "Students with no Zoom attendance are marked ABSENT only when every Zoom joiner "
                    "has been identified; otherwise they stay NOT VERIFIED."
                ),
                validators=[django.core.validators.MaxValueValidator(1440)],
            ),
        ),
    ]
