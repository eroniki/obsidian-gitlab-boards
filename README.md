# GitLab Boards for Obsidian

See your GitLab issue boards in an Obsidian tab, next to your notes. Works with gitlab.com and self-managed GitLab,
for project boards and group boards.

> Status: 0.1.0, the first release. Boards, editing, issues as notes, backlinks and the dependency graph work.
> A sibling of the [GitHub Projects](https://github.com/eroniki/obsidian-github-projects) plugin.

## Before you install

- **Works with gitlab.com and self-managed GitLab** over https. Every list type shows: Open, Closed, label, assignee,
  milestone, iteration and status lists (the last four come with GitLab Premium and Ultimate).
- **Network use.** The plugin talks only to the GitLab address in its settings, and only when you open or refresh a
  board or test the connection. Nothing is sent anywhere else, and there is no telemetry.
- **It changes GitLab only when you do**: moving a card, saving the edit dialog, closing or creating an issue.
  To edit, the token needs the `api` scope; with `read_api` the board is read-only and edits are refused.
- **It writes to your vault** only where you ask: issue notes in the folder you choose for a board, and
  Obsidian's graph color groups when you run the color command, and board canvases in the folder you choose
  when you open a board as canvas.
- **Your token is stored in plain text** in `.obsidian/plugins/gitlab-boards/data.json`. See [SECURITY.md](SECURITY.md).

## Install

Once it's in Obsidian's community directory: **Settings → Community plugins → Browse**, search for
"GitLab Boards", install and enable it.

To install by hand, download `main.js`, `manifest.json` and `styles.css`
from the [latest release](https://github.com/eroniki/obsidian-gitlab-boards/releases/latest) into
`<vault>/.obsidian/plugins/gitlab-boards/`, then enable the plugin.

## Features

- **Boards** from a project or a group, with the board's own lists in GitLab's order: Open, the lists by position,
  then Closed. Lists keep their label colour, show how many issues they hold, and flag a list over its WIP limit.
- **Cards** show the title (a link to the issue), labels in their colours, reference, milestone, due date, weight
  and assignees. Confidential issues are marked.
- Each list loads 20 cards at first, like GitLab's own board; **Load more** fetches the next 20.
- **Editing** (changes show at once and roll back if GitLab refuses them):
  - drag cards between lists, or up and down within one. GitLab applies the list's meaning: a label list adds its
    label and removes the old one, Closed closes the issue, an assignee or milestone list sets it;
  - right-click a card (or tap its ⋯ button on mobile) to move it to another list, close or reopen it, copy its
    reference or open it in GitLab;
  - click a card to edit its title, labels, assignees, milestone, due date, weight and confidentiality;
  - **+** on a list creates an issue in it, with the list's label, assignee, milestone or iteration. On a group
    board you pick the project.
- **Issues as notes** (optional, per board): one note per issue with its fields in frontmatter, ready for Dataview
  and Bases. Change `list`, `title`, `labels`, `state`… in a note and the change goes to GitLab.
- **Graph tags and colors**: notes get tags such as `#gl/list/doing` and `#gl/label/bug`, and a command colors
  Obsidian's graph by list, label, assignee, milestone or state, in GitLab's own label colors.
- **Backlinks for issues**: notes that mention an issue show up on its card, in its edit dialog and in the
  **GitLab links** pane, whether they use a GitLab URL, `group/project#12`, or a `[[link]]` to the issue's note.
- **Dependency graph**: a board's parent/child, blocking and related links drawn as a graph, colored by list,
  label, assignee, milestone or state. Blocked open issues are outlined in red. Needs GitLab 16 or later.
- Fold and unfold lists. Lists folded in GitLab start folded.
- A quick filter box that matches words in the title, `#number`, labels, `@assignee`, milestone and type.
- Auto refresh, off by default, at most once a minute and at least once a day.
- Works on desktop and mobile.

### Plans

- Board filters (assignee, label, milestone) on the server side

## Setup

1. Create a personal access token with the `api` scope (or `read_api` to only look): on GitLab, **User settings → Access tokens**
   (on gitlab.com: <https://gitlab.com/-/user_settings/personal_access_tokens>). A group or project access token
   works too. Without a token, only public boards show.
2. In Obsidian, open **Settings → GitLab Boards**. Leave the address as `https://gitlab.com`, or enter your
   self-managed GitLab's address. Paste the token. **Test** checks the connection.
3. **Add a board**: paste the board's address from GitLab, such as
   `https://gitlab.com/my-group/my-project/-/boards/12` or `https://gitlab.com/groups/my-group/-/boards/3`.
   You can also type a project or group path, like `my-group/my-project`, and pick one of its boards.
4. Run **GitLab Boards: Open board** or click the ribbon icon.

## Issues as notes

In **Settings → GitLab Boards**, type a folder next to a board (for example `GitLab/Web`) and press **Sync notes**.
The plugin then keeps one note per issue on the board in that folder:

```yaml
---
title: Fix login bug
reference: my-group/web#12
project: my-group/web
iid: 12
state: open           # open or closed
list: Doing           # the board list the card is in
labels: [Doing, bug]
assignees: [ada]
milestone: "1.0"
due_date: 2026-12-31
weight: 3
confidential: false
gitlab_url: https://gitlab.com/my-group/web/-/issues/12
tags: [gl/list/doing, gl/label/doing, gl/label/bug, gl/assignee/ada, gl/milestone/1-0, gl/state/open, gl/project/web]
archived: false       # true once the issue leaves the board
parent: "[[Epic note]]"  # relations: links to synced notes, or group/project#12
children: []
blocked_by: ["[[Issue 9]]"]
blocking: []
related: [my-group/api#4]
glb_id: gid://gitlab/Issue/123   # links the note to the issue; don't change it
glb_board: https://gitlab.com/my-group/web/-/boards/3
---
```

- Notes sync whenever the board is opened, refreshed or edited, and with the **Sync board notes** command.
  Sync loads every card of the board (up to 500 a list, and the 100 most recently closed).
- Edit `title`, `state`, `list`, `labels`, `assignees`, `milestone`, `due_date`, `weight` or `confidential` in a
  note and the change goes to GitLab a moment later. Changing `list` moves the card, just like dragging it.
  Labels, milestones and lists are matched by name, ignoring case; anything that doesn't match is reported and put back.
- The other keys come from GitLab and are overwritten on sync. Your own keys, your own tags and the note body are never
  touched, and notes are never renamed or deleted.
- Closed issues get a note only if they already had one.

Example Dataview query:

```dataview
TABLE list, assignees, due_date FROM "GitLab/Web" WHERE !archived AND state = "open" SORT due_date
```

**Graph colors.** Turn on *Tags* in Obsidian's graph filters and every list, label and person becomes a hub its
issues cluster around. The command *Color the graph view by list, label, assignee, milestone or state* adds graph
color groups for one of them, using GitLab's label and list colors. It replaces only groups it made before. Change
or clear the tag prefix (`gl`) in settings.

## Backlinks

The plugin indexes your notes for mentions of GitLab issues:

- an issue URL on your GitLab (`https://gitlab.com/group/project/-/issues/12`, or `…/-/work_items/12`);
- shorthand `group/project#12` (any depth of subgroups);
- a `[[link]]` to the issue's synced note.

Mentions in code blocks and inline code don't count. A card with linked notes shows a 🔗 count; click it for the
list. The issue's edit dialog lists them too. **Show GitLab links for the current note** opens a sidebar pane that
follows the open note: on an issue note it shows every note that mentions the issue with the line it's on; on any
note it shows the issues the note mentions, with their list and board. **Link GitLab mentions in this note to issue
notes** turns bare mentions into `[[Issue note|web#12]]` links. Shorthand that matches no known issue is left out of
the pane, since `owner/repo#12` may as well be a GitHub reference.

## Dependency graph

The **git-fork** button in a board's header, or the command **Open board dependency graph**, shows the board's
issues and the links between them: parent to child (epics and tasks), blocker to blocked, and related (dashed, no
direction). Toggle each kind, color the nodes by list, label, assignee, milestone or state, include items that
aren't on the board (an epic, another project's blocker), and hide issues with no links. Click a node to edit the
issue; items outside the board open in GitLab. The quick filter works here as on the board.

Relations come from GitLab's work items API (GitLab 16 or later; blocking links need Premium). On older GitLab the
graph shows a note instead, and the board and notes work as before.

## Board canvas

The **layout-grid** button in a board's header, or the command **Open current board as canvas**, writes the board to a canvas file
in your vault (folder **Board canvases**, changeable in settings) and opens it in Obsidian's own Canvas. Columns
are groups, issues are cards with their key, title, labels, fields and assignees, done cards are green, and
swimlanes stack under each other. The canvas updates each time the board refreshes. Your own notes, cards and
arrows on it are kept, and a card you moved stays where you put it until the board changes. Delete the canvas
file to stop the updates.

The GitHub Projects, GitLab Boards and Jira Boards plugins share this canvas code, so a board looks the same
whichever service it comes from. `src/canvas/boardCanvas.ts`, `src/canvas/canvasFile.ts` and
`tests/boardCanvas.test.ts` are identical in all three repositories; change them in all three together.

## Development

```bash
npm ci
npm run dev     # rebuilds main.js on change
npm run lint    # ESLint with Obsidian's plugin rules
npm test        # unit tests
npm run build   # type check and production build
```

Symlink or copy `main.js`, `manifest.json` and `styles.css` into `<vault>/.obsidian/plugins/gitlab-boards/` to try it.
See [CONTRIBUTING.md](CONTRIBUTING.md).

## Releasing

Versions follow [Semantic Versioning](https://semver.org/). While the version is 0.x, a breaking change bumps the
minor version; from 1.0.0 it bumps the major version. Breaking means a user has to do something after updating:

- a setting is renamed or removed without migrating it;
- a command id changes (that drops the user's hotkey for it);
- `minAppVersion` goes up.

New features bump the minor version, fixes the patch version.

To release:

1. Move the **Unreleased** entries in `CHANGELOG.md` under a new version heading with today's date, and commit
   (`npm version` refuses to run with uncommitted changes).
2. `npm version patch` (or `minor` / `major`). This updates `package.json`, `manifest.json` and `versions.json`,
   commits, and tags the commit with the bare version (`0.1.1`, no `v`), which is what Obsidian expects.
3. `git push --follow-tags`. The release workflow checks the versions match, runs lint, tests and build, and opens a
   draft GitHub release with `main.js`, `manifest.json` and `styles.css` attached.
4. Read the draft and publish it.

## License

MIT
