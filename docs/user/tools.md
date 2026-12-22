# MCP servers and skills

T3 Code can add MCP servers to the agent sessions on an environment and hide skills from its
agents. Add, edit and remove servers in **Settings → Tools**, or ask an agent to add one: it asks you
for any key in a private card. Either way, a value marked **Secret** goes to T3 Code's secret store,
never into settings.json. You can also edit the environment's `<t3-home>/userdata/settings.json`
(`~/.t3/userdata/settings.json` by default) yourself. T3 Code reads the file as soon as it's saved.
Agent sessions get the change when they next start.

**Found in your agents** in Settings → Tools lists the servers Claude, Codex, Grok Build, Kiro,
Antigravity and fx load from their own config files on that environment. **Add** copies one
into T3 Code's list, so every agent gets it. `${NAME}` references come along; keys and other values
written into the agent's config don't, so the form asks for them again. T3 Code never changes those
files. A server that signs in with OAuth needs signing in again in T3 Code.

If the file isn't valid JSON or holds a value T3 Code can't read, T3 Code runs on default settings
until the file is fixed. The server log says what it couldn't read.

## MCP servers

Servers go under `mcpServers`, keyed by name. A name starts with a lowercase letter and uses only
lowercase letters, digits, `-` and `_`, up to 48 characters. Otherwise the JSON from a server's docs
works as written. Never put a key or token in this file. Name an environment variable instead, as
`${NAME}`, `${NAME:-default}` or `${env:NAME}`:

```json
{
  "mcpServers": {
    "playwright": { "command": "npx", "args": ["@playwright/mcp@latest"] },
    "github": {
      "url": "https://api.githubcopilot.com/mcp/",
      "headers": { "Authorization": "Bearer ${GITHUB_TOKEN}" }
    }
  }
}
```

T3 Code fills in variables when an agent session starts, from the environment T3 Code runs in. On
macOS and Linux it also reads them from your login shell, so an `export` in your shell profile works
for the desktop app too. A server that names a variable that isn't set is left out of the session,
and the server log says which variable.

A key an agent saved shows in the file as an empty value with `"valueRedacted": true`. Leave that
line as it is to keep the key. Keys are stored under the server's name, so after renaming a server,
ask an agent to set its keys again. T3 Code reads a value you write as written: a key typed into the
file reaches the server as written. Header values and OAuth client secrets show hidden in the app,
and the next settings save moves them to the secret store.

Most servers that sign in with OAuth need nothing more: the first agent session that uses one shows
a notice with a **Sign in** button. Some, such as Google's, only accept a client you registered with
them yourself. In Settings → Tools, edit the server and fill in **OAuth client**, or give that
client's ID and secret under `oauth` in the file, the secret as a `${NAME}` variable or saved by an
agent like any other key:

```json
{
  "mcpServers": {
    "gmail": {
      "url": "https://gmailmcp.googleapis.com/mcp/v1",
      "oauth": {
        "clientId": "1234-abc.apps.googleusercontent.com",
        "clientSecret": "${GMAIL_CLIENT_SECRET}"
      }
    }
  }
}
```

With **Settings → Labs → MCP gateway** on, T3 Code signs in to such servers itself, and every agent
that gets your servers reaches them through T3 Code, which keeps the sign-in out of the agent's
config. With it off, only Claude and Codex use `oauth`; other agents connect without it.

Set `"enabled": false` on a server to switch it off without removing it. The names `t3-code` and
`t3-code-direct` are taken by T3 Code's own servers.

These servers come on top of the ones each agent loads from its own config, which T3 Code never
edits. Claude, Codex, Grok Build, OpenCode and the ACP agents (such as Kiro and Antigravity) get
them. An ACP agent that doesn't support URL servers gets only the command ones, plus the servers
T3 Code signed in to through the MCP gateway. OpenCode 1.x gets
them only when T3 Code starts the OpenCode server, not on one set by URL. Muse Code and Pi aren't
supported yet.

## Skills

`"disabledSkills": ["grill-me"]` hides those skills from agents on the environment. Use each skill's
exact name. Only Claude, Codex and OpenCode apply it; other agents have no way to hide one skill, so they
can still use it.

## Shared skills

**Settings → Skills** manages the skills in `~/.agents/skills` on an environment. They apply to your
agents whether or not T3 Code started them. Changing them needs permission to change that
environment's settings.

- **Switch a skill off** to move it to `~/.agents/skills-off`, and on to move it back. T3 Code also
  adds and removes links for Claude and Antigravity, which don't read the shared folder. **Repair**
  adds links that are missing, such as for a skill you installed yourself.
- **Auto-load** decides whether agents may load a skill by themselves. Off, the skill stays installed
  and runs only when you call it, for example with `$review`. T3 Code writes this into the skill
  (`SKILL.md`, and `agents/openai.yaml` for Codex), so it also applies in the terminal. It's tested
  with Claude, Codex, Pi and Antigravity; other agents may ignore it. Skills in a project, from a
  plugin or built into an agent aren't listed here and keep loading by themselves.
- **Own copies** stay. If an agent has its own copy of a skill you switched off, the page says so and
  that agent can still use it.
- **Conflicts** change nothing. When another folder or link already holds the name, move or remove
  one of the two named paths, then try again.
- **Create** a skill with a name, a description and instructions. To start from a saved prompt,
  choose **Save as skill** on it in **Settings → Prompts**. The prompt stays.
- **Edit** a skill to see all its files, `SKILL.md` first. In the web and desktop apps you can change
  every text file up to 1 MB, and add, rename and delete files. The mobile apps edit the instructions
  only. If a file changed since you opened it, T3 Code asks before replacing it. For a skill folder
  that is a link, you change the files it points to.
- **Delete** removes the folder for good. For a skill folder that is a link, only the link goes.

A running agent session may keep the old skills. Run **Restart agent session** from the command
palette so your next message picks up the change.

## Per project

Ask an agent to add a server for one project only, or to switch one off there. Select the project
in **Settings → Tools** to see the servers it adds, sign in to or out of one, or remove it. In the
file, `projectSettingsOverrides`, keyed by project id, changes these for one project:

```json
{
  "projectSettingsOverrides": {
    "<project id>": {
      "mcpServers": {
        "linear": { "enabled": false },
        "tracker": { "command": "tracker-mcp" }
      },
      "disabledSkills": { "grill-me": false, "prepare-pr": true }
    }
  }
}
```

A server with a command or URL is added to the project, replacing an environment server of the same
name. One with only `"enabled"` switches an environment server off or on for the project. Under
`disabledSkills`, `true` hides a skill in the project and `false` brings back one the environment
hides.
