"""
Certificate design rules shared by the template API.

The design is drawn by the website (components/CertificateRenderer.tsx); the
choices accepted here are the ones it knows how to draw. Pictures (logos,
signatures, seal, watermark) are stored inline as small data URLs, so their size
is capped to keep the public template response light.
"""
import re

# The design used until an admin saves one, and the starting point for a new
# course design. No invented signatory names: a signature appears only once an
# admin fills it in.
CLEAN_DEFAULTS = {
    'title': 'Certificate of Completion',
    'institute_name': 'Natya Arts Academy',
    'institute_tagline': 'Classical Indian Arts',
    'presentation_line': 'This certificate is proudly presented to',
    'description_text': 'for successfully completing the course',
    'theme': 'temple_gold',
    'border_style': 'ornate_gold',
    'signatory1_name': '',
    'signatory1_title': '',
    'signatory1_signature': '',
    'signatory1_font': 'Great Vibes',
    'signatory2_name': '',
    'signatory2_title': '',
    'signatory2_signature': '',
    'signatory2_font': 'Alex Brush',
    'logo_url': '',
    'logo_size': 'md',
    'secondary_logo_url': '',
    'secondary_logo_size': 'sm',
    'watermark_url': '',
    'watermark_opacity': 0.06,
    'seal_type': 'gold_medallion',
    'seal_url': '',
    'seal_text': 'NATYA ARTS ACADEMY • CERTIFIED',
    'name_font_style': 'great_vibes',
    'title_font_size': 'md',
    'custom_gold_color': '',
    'show_qr': True,
    'show_verification_id': True,
    'show_issue_date': True,
}

CHOICES = {
    'theme': {'temple_gold', 'royal_maroon', 'silk_ivory', 'obsidian_gold'},
    'border_style': {'ornate_gold', 'double_temple', 'modern_clean'},
    'seal_type': {'gold_medallion', 'custom_seal', 'none'},
    'name_font_style': {'great_vibes', 'pinyon_script', 'alex_brush', 'cormorant', 'cinzel', 'playfair'},
    'title_font_size': {'sm', 'md', 'lg', 'xl'},
    'logo_size': {'sm', 'md', 'lg', 'xl'},
    'secondary_logo_size': {'sm', 'md', 'lg'},
    'signatory1_font': {'Great Vibes', 'Alex Brush', 'Pinyon Script'},
    'signatory2_font': {'Great Vibes', 'Alex Brush', 'Pinyon Script'},
}

IMAGE_FIELDS = (
    'logo_url', 'secondary_logo_url', 'watermark_url', 'seal_url',
    'signatory1_signature', 'signatory2_signature',
)
# About 1.1 MB of picture once decoded; the editor shrinks pictures well below this.
MAX_IMAGE_CHARS = 1_500_000
IMAGE_RE = re.compile(r'^(data:image/(png|jpeg|webp|svg\+xml);base64,[A-Za-z0-9+/=\s]+|https://\S+|/[\w\-./]+)$')
COLOR_RE = re.compile(r'^(#[0-9A-Fa-f]{6})?$')


def image_problem(value):
    """Why a picture value cannot be saved, or None."""
    if not value:
        return None
    if len(value) > MAX_IMAGE_CHARS:
        return 'This picture is too large. Please use a smaller file (under 1 MB).'
    if not IMAGE_RE.match(value):
        return 'Use a PNG, JPG, WebP or SVG picture.'
    return None
