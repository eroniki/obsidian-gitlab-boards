# Security

## Your GitLab access token

The plugin needs a GitLab access token to read private boards.

- It is stored in your vault, in `.obsidian/plugins/gitlab-boards/data.json`, in plain text.
  Anyone who can read that file can use the token with its access. Don't commit it to a
  public repository or sync it to a shared folder.
- The token is only ever sent to the GitLab address you entered, over HTTPS, in the `Authorization` header.
  The plugin refuses http addresses, and won't add a board from another host.
- Give the token the narrowest scope that does the job: `read_api` to look, `api` to edit (GitLab has no
  narrower scope that can edit issues). Set an expiry date. A project or group access token limits it to one
  project or group.
- If you think it leaked, revoke it on GitLab under **User settings → Access tokens**.

## Reporting a vulnerability

Please don't open a public issue. Use GitHub's private reporting:
<https://github.com/eroniki/obsidian-gitlab-boards/security/advisories/new>.
You'll get a reply within a week.
