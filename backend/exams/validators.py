"""Files in exams: photos of answer sheets (or a PDF), recordings, and pictures in questions."""
import os
from dataclasses import dataclass

from rest_framework.exceptions import ValidationError

from chat.validators import validate_chat_attachment_content

from .models import ExamQuestion

MB = 1024 * 1024
ANSWER_TYPES = ('jpg', 'jpeg', 'png', 'webp', 'pdf')
IMAGE_TYPES = ('jpg', 'jpeg', 'png', 'webp')
AUDIO_TYPES = ('mp3', 'm4a', 'aac', 'wav', 'ogg', 'oga', 'opus', 'webm')
VIDEO_TYPES = ('mp4', 'mov', 'm4v', 'webm', '3gp', 'mkv')
MAX_ANSWER_BYTES = 20 * MB
MAX_IMAGE_BYTES = 5 * MB
MAX_FILES_PER_ANSWER = 10
# Bigger files than this are sent straight to file storage by the website (see storage.py).
MAX_FORM_BYTES = 20 * MB

CONTENT_TYPES = {
    'mp3': 'audio/mpeg', 'm4a': 'audio/mp4', 'aac': 'audio/aac', 'wav': 'audio/wav', 'ogg': 'audio/ogg',
    'oga': 'audio/ogg', 'opus': 'audio/ogg', 'mp4': 'video/mp4', 'mov': 'video/quicktime', 'm4v': 'video/mp4',
    '3gp': 'video/3gpp', 'mkv': 'video/x-matroska',
}


@dataclass(frozen=True)
class FileRules:
    types: tuple
    max_bytes: int
    max_files: int
    media: bool


ANSWER_RULES = FileRules(ANSWER_TYPES, MAX_ANSWER_BYTES, MAX_FILES_PER_ANSWER, media=False)
AUDIO_RULES = FileRules(AUDIO_TYPES, 100 * MB, 5, media=True)
VIDEO_RULES = FileRules(VIDEO_TYPES, 1024 * MB, 5, media=True)


def rules_for(question_type):
    """What a student may upload for a question of this type."""
    if question_type == ExamQuestion.Type.AUDIO:
        return AUDIO_RULES
    if question_type == ExamQuestion.Type.VIDEO:
        return VIDEO_RULES
    return ANSWER_RULES


def extension(name):
    return os.path.splitext(name or '')[1].lower().lstrip('.')


def content_type(name, question_type):
    ext = extension(name)
    if ext == 'webm':
        return 'audio/webm' if question_type == ExamQuestion.Type.AUDIO else 'video/webm'
    return CONTENT_TYPES.get(ext, 'application/octet-stream')


def size_text(max_bytes):
    return f"{max_bytes // (1024 * MB)} GB" if max_bytes >= 1024 * MB else f"{max_bytes // MB} MB"


def check_name_and_size(name, size, types, max_bytes):
    ext = extension(name)
    if ext not in types:
        raise ValidationError({"detail": f"Please choose one of these types: {', '.join(t.upper() for t in types)}."})
    if type(size) is not int or size <= 0:
        raise ValidationError({"detail": "This file is empty. Please choose another one."})
    if size > max_bytes:
        raise ValidationError({"detail": f"The file is too big. The limit is {size_text(max_bytes)}."})


def check_file(file, types, max_bytes):
    if not file:
        raise ValidationError({"detail": "Please choose a file."})
    check_name_and_size(file.name, file.size, types, max_bytes)
    ext = extension(file.name)
    if ext in AUDIO_TYPES or ext in VIDEO_TYPES:
        position = file.tell()
        start = file.read(32)
        file.seek(position)
        if not looks_like_media(start, ext):
            raise ValidationError({"detail": "This file could not be read. Please choose another one."})
        return
    try:
        validate_chat_attachment_content(file)
    except Exception:
        raise ValidationError({"detail": "This file could not be read. Please choose another one."})


# The first bytes of a real recording, by the kind of file it is.
_MP4_BOXES = (b'ftyp', b'moov', b'mdat', b'wide', b'free', b'skip', b'pnot')


def looks_like_media(start, ext):
    """True when the first bytes of the file fit its type (a renamed document does not)."""
    if ext in ('mp4', 'mov', 'm4v', 'm4a', '3gp'):
        return start[4:8] in _MP4_BOXES
    if ext in ('webm', 'mkv'):
        return start.startswith(b'\x1a\x45\xdf\xa3')
    if ext in ('ogg', 'oga', 'opus'):
        return start.startswith(b'OggS')
    if ext == 'wav':
        return start.startswith(b'RIFF') and start[8:12] == b'WAVE'
    if ext in ('mp3', 'aac'):
        # ID3 tags, or straight into the sound (an MPEG or AAC frame starts with 11 set bits).
        return start.startswith(b'ID3') or (len(start) > 1 and start[0] == 0xFF and start[1] & 0xE0 == 0xE0)
    return False
