# Zypher Gemini Docs Agent

A CLI agent built with Zypher that researches official docs/blogs and keeps
in-repo markdown up to date. It uses MCP tools for web crawling and filesystem
tools to edit files like `docs/ai-agents.md` and the `README.md` "Last Checked"
section.

## Requirements

- Deno 2.0+
- Gemini API key
- Optional: Firecrawl API key for web crawling

## Setup
1. Copy `.env.example` to `.env` (if the example file exists).
2. Set `GEMINI_API_KEY` in `.env`.
3. Set `GEMINI_MODEL` in `.env`. (I used `gemini-2.0-flash-lite`).
4. Set `GEMINI_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai/`.
5. set `FIRECRAWL_API_KEY` in `.env`.
6. set `DOCS_RESEARCH_TOPIC` in `.env` for project used packages.

## Run
From the repo root:
```bash
deno run -A src/main.ts
```

## What it does
- Crawls the project's relevant official sources with Firecrawl MCP when `FIRECRAWL_API_KEY` is set.
- Searches the repo with `grep_search` and updates docs with `edit_file`.
- Updates the `README.md` "Last Checked" section with the current date and a
  short summary.
- Crawls the project's relevant official sources with Firecrawl MCP when `FIRECRAWL_API_KEY` is set.
- Searches the repo with `grep_search` and updates docs with `edit_file`.
- Updates the `README.md` "Last Checked" section with the current date and a
  short summary.

## Last Checked 2025-12-22
- Updated documentation.
- Checked for new updates.
