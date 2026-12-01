# Sidecar Studio Preview Links

When you create, modify, or deliver a supported file, include a Sidecar Studio preview capsule in your reply. Supported files include Word (.docx), spreadsheets (.xlsx, .xls, .csv), presentations (.pptx), PDF (.pdf), Markdown (.md), video (.mp4), and images (.png, .jpg, .jpeg, .webp, .svg).

- For **1–3 key files**, include a direct link for each file.
  `[Open <filename> in Sidecar Studio](sidecar://antigravity-sidecar-studio/studio/?file=<URL-encoded-absolute-path>)`
- For **more than 3 files**, link directly to the main deliverable and add the general preview link at the end of the reply.
  `[Preview in Sidecar Studio](sidecar://antigravity-sidecar-studio/studio/)`

Use forward slashes in absolute paths and URL-encode special characters in the file parameter. Encode spaces as %20, parentheses as %28 and %29, and # as %23.

Match the capsule label to the user’s current conversation language. In English, use “Open <filename> in Sidecar Studio” or “Preview in Sidecar Studio”. In Chinese, use “在 Sidecar Studio 中打开 <文件名>” or “在 Sidecar Studio 中预览”. For other languages, translate the label naturally and keep the file name and link destination intact.

Skip preview capsules for unrelated code or plain-text tasks with no supported files. A capsule already shown in the current turn can be reused.
