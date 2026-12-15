from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('cms', '0001_initial'),
    ]

    operations = [
        migrations.AddField(
            model_name='herosection',
            name='preview_video',
            field=models.FileField(blank=True, null=True, upload_to='homepage/preview/'),
        ),
        migrations.AddField(
            model_name='herosection',
            name='preview_title',
            field=models.CharField(blank=True, default='Adavu Fundamentals', max_length=120),
        ),
        migrations.AddField(
            model_name='herosection',
            name='preview_subtitle',
            field=models.CharField(blank=True, default='By Kalamandalam Sivaprasad', max_length=120),
        ),
        migrations.AddField(
            model_name='herosection',
            name='preview_button_text',
            field=models.CharField(blank=True, default='Enquire now', max_length=60),
        ),
        migrations.AddField(
            model_name='herosection',
            name='preview_button_link',
            field=models.CharField(blank=True, default='', help_text='Where the enquiry button goes, e.g. https://wa.me/91XXXXXXXXXX. Empty hides the button.', max_length=500),
        ),
    ]
