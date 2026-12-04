"""WSGI entry point. Reclaim Cloud's Apache/mod_wsgi looks for `application` here."""

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from app import app as application  # noqa: E402
