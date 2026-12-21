from django.contrib import admin
from .models import HeroSection, Feature, Moment, MomentComment, AppBanner

@admin.register(HeroSection)
class HeroSectionAdmin(admin.ModelAdmin):
    list_display = ('title', 'subtitle')
    
    # Ensure only one instance of HeroSection can exist
    def has_add_permission(self, request):
        if self.model.objects.count() >= 1:
            return False
        return super().has_add_permission(request)

@admin.register(Feature)
class FeatureAdmin(admin.ModelAdmin):
    list_display = ('title', 'order')
    ordering = ('order',)


@admin.register(Moment)
class MomentAdmin(admin.ModelAdmin):
    list_display = ('id', 'title', 'is_published', 'comments_enabled', 'created_at', 'deleted_at')
    list_filter = ('is_published', 'comments_enabled')
    search_fields = ('title', 'caption')
    raw_id_fields = ('created_by', 'deleted_by')


@admin.register(MomentComment)
class MomentCommentAdmin(admin.ModelAdmin):
    list_display = ('id', 'moment', 'user', 'created_at', 'deleted_at')
    search_fields = ('text',)
    raw_id_fields = ('moment', 'user', 'deleted_by')


@admin.register(AppBanner)
class AppBannerAdmin(admin.ModelAdmin):
    list_display = ('id', 'title', 'is_active', 'starts_at', 'ends_at', 'show_on_iphone', 'deleted_at')
    list_filter = ('is_active', 'show_on_iphone')
    search_fields = ('title', 'message')
    raw_id_fields = ('course', 'created_by')
