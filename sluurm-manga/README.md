# Sluurm self-hosted manga library

Manga pages are served by GitHub Pages from this repository. The reader does not redirect to AniList, publisher sites, or third-party reading services.

## Add a title

1. Add a folder for the title under `sluurm-manga/`.
2. Add chapter page images to that folder. Use JPG, PNG, or WebP files that you own or are licensed to host.
3. Add the title to `library.json` using this structure:

```json
{
  "manga": [
    {
      "id": "my-original-manga",
      "title": "My Original Manga",
      "year": "2026",
      "description": "A short description.",
      "cover": "sluurm-manga/my-original-manga/cover.webp",
      "chapters": [
        {
          "title": "Chapter 1",
          "pages": [
            "my-original-manga/chapter-01/001.webp",
            "my-original-manga/chapter-01/002.webp"
          ]
        }
      ]
    }
  ]
}
```

Paths in `cover` and `pages` are relative to the site root for cover images, and relative to `sluurm-manga/` for chapter page entries. Keep page filenames in reading order. The reader builds the image URLs locally under `sluurm-manga/`.

Only add original work, public-domain material, or chapters you have permission to distribute. The initial manifest is intentionally empty; no copyrighted chapters have been copied into this repository.
