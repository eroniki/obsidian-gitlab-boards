# Security

## Your GitLab access token

The plugin needs a GitLab access token to read private boards.

- It is stored in your vault, in `.obsidian/plugins/gitlab-boards/data.json`, in plain text.
  Anyone who can read that file can use the token with its access. Don't commit it to a
  public repository or sync it to a shared folder.
- The token is only ever sent to the GitLab address you entered, over HTTPS, in the `Authorization` header.
  The plugin refuses http addresses, and won't add a board from another host.
- This version only reads from GitLab, so give the token the `read_api` scope and nothing more, and an expiry date.
- If you think it leaked, revoke it on GitLab under **User settings → Access tokens**.

## Reporting a vulnerability

Please don't open a public issue. Use GitHub's private reporting:
<https://github.com/eroniki/obsidian-gitlab-boards/security/advisories/new>.
You'll get a reply within a week.
