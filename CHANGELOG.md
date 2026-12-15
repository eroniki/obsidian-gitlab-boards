# Changelog

All notable changes to this plugin are listed here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow
[Semantic Versioning](https://semver.org/) as described in [Releasing](README.md#releasing).

## [Unreleased]

## [0.2.0] - 2026-12-15

### Added

- **Open as canvas**: writes the board to a canvas file and opens it in Obsidian's Canvas, columns as groups and
  issues as cards, the same look as the GitLab, GitHub and Jira board plugins. The canvas updates when the board
  refreshes and keeps your own notes and arrows on it.

## [0.1.0] - 2026-12-13

### Added

- Open a GitLab project or group issue board in a tab, from gitlab.com or a self-managed GitLab, with every list
  type in GitLab's order, label colours, issue counts and WIP limits.
- Cards with labels, reference, milestone, due date, weight and assignees; 20 per list with **Load more**.
- Fold lists, a quick filter, auto refresh and a connection test in settings. Add a board from its address, or
  from a project or group path with a board picker.
- Editing: drag cards between lists or reorder them, close and reopen, edit title, labels, assignees, milestone,
  due date, weight and confidentiality, and create issues in a list. Changes show at once and roll back if GitLab
  refuses them.
- Issues as notes: one note per board issue with its fields in frontmatter, two-way for title, state, list,
  labels, assignees, milestone, due date, weight and confidentiality.
- Tags for lists, labels, assignees, milestones, state and project, and a command that colors Obsidian's graph by
  one of them.
- Backlinks: notes that mention an issue by URL, `group/project#12` or a link to its note show on its card, in its
  dialog and in the GitLab links pane, and a command turns bare mentions into links.
- Dependency graph of a board's parent/child, blocking and related links, and the same relations in issue notes
  (`parent`, `children`, `blocked_by`, `blocking`, `related`) as links to the related issues' notes.

[Unreleased]: https://github.com/eroniki/obsidian-gitlab-boards/compare/0.2.0...HEAD
[0.2.0]: https://github.com/eroniki/obsidian-gitlab-boards/compare/0.1.0...0.2.0
[0.1.0]: https://github.com/eroniki/obsidian-gitlab-boards/releases/tag/0.1.0
