# AI workflow note

## Tools used

OpenAI Codex was used as the coding assistant in the shared workspace. The implementation was written and reviewed against the assignment requirements, with the final project files retained as the review artifact.

## Where AI helped

AI helped turn the broad prompt into a small end-to-end slice, sketch the SQLite/API boundary, draft the UI and documentation, and enumerate permission and input-validation cases early. Keeping the stack on Python's standard library avoided dependency setup and made the demo easier to run.

## Changes and rejected output

The initial scope was narrowed to Markdown/text import and seeded demo users, rather than taking on `.docx`, real-time collaboration, or a production auth provider. The mock identity mechanism is clearly labeled as demo-only. The content sanitizer was added to the backend so imported or edited HTML is restricted to the editor's formatting vocabulary. No AI-generated claims about deployment, browser coverage, or video completion were included.

## Verification

The Python test suite checks share authorization, persistence, and removal behavior, and checks that rich-text sanitization removes active content and event handlers. The app can also be exercised locally using the setup steps in the README. 

No hosted deployment or recorded walkthrough is claimed in this submission because those external steps need an authorized account and destination.