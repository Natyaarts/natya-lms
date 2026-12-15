from django.db import models

class HeroSection(models.Model):
    title = models.CharField(max_length=255, default="Mastering Indian Classical Arts.")
    subtitle = models.CharField(max_length=255, default="Welcome to Natya LMS")
    description = models.TextField(default="Premium pre-recorded masterclasses, multi-lingual AI dubbing, and structured learning for all.")
    button_text = models.CharField(max_length=100, default="Browse Masterclasses")
    button_link = models.CharField(max_length=255, default="/courses")
    bg_image_url = models.URLField(max_length=500, default="https://natyaarts.com/img/hero.png")

    # Homepage class preview: a short clip so people enquiring can see a real class.
    preview_video = models.FileField(upload_to='homepage/preview/', blank=True, null=True)
    preview_title = models.CharField(max_length=120, blank=True, default="Adavu Fundamentals")
    preview_subtitle = models.CharField(max_length=120, blank=True, default="By Kalamandalam Sivaprasad")
    preview_button_text = models.CharField(max_length=60, blank=True, default="Enquire now")
    preview_button_link = models.CharField(
        max_length=500, blank=True, default="",
        help_text="Where the enquiry button goes, e.g. https://wa.me/91XXXXXXXXXX. Empty hides the button.",
    )

    def __str__(self):
        return "Hero Section Settings"

    class Meta:
        verbose_name_plural = "Hero Section"

class Feature(models.Model):
    title = models.CharField(max_length=255)
    description = models.TextField()
    order = models.IntegerField(default=0)

    class Meta:
        ordering = ['order']

    def __str__(self):
        return self.title
