"""Files in exams: photos of answer sheets (or a PDF), and pictures in questions."""
import os

from rest_framework.exceptions import ValidationError

from chat.validators import validate_chat_attachment_content

ANSWER_TYPES = ('jpg', 'jpeg', 'png', 'webp', 'pdf')
IMAGE_TYPES = ('jpg', 'jpeg', 'png', 'webp')
MAX_ANSWER_BYTES = 20 * 1024 * 1024
MAX_IMAGE_BYTES = 5 * 1024 * 1024
MAX_FILES_PER_ANSWER = 10


def check_file(file, types, max_bytes):
    if not file:
        raise ValidationError({"detail": "Please choose a file."})
    ext = os.path.splitext(file.name or '')[1].lower().lstrip('.')
    if ext not in types:
        raise ValidationError({"detail": f"Please choose one of these types: {', '.join(t.upper() for t in types)}."})
    if file.size > max_bytes:
        raise ValidationError({"detail": f"The file is too big. The limit is {max_bytes // (1024 * 1024)} MB."})
    try:
        validate_chat_attachment_content(file)
    except Exception:
        raise ValidationError({"detail": "This file could not be read. Please choose another one."})
