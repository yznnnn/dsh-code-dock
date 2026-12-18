# DSH Code Server Bridge

The extension runs inside code-server's extension host. It:

- sends the absolute path and line range of the active editor selection (or the current line when there is no selection) to the DSH plugin's loopback event endpoint; the selected text itself is not sent;
- adds a Source Control title-bar action that prompts for optional commit-message requirements, collects the repository's branch, recent commit style and Git changes, and asks the DSH Host to generate a commit message with the current DSH session's model; the default message language follows code-server's current UI language (`vscode.env.language`) unless the user requirements specify one, then writes the text into the Git commit message input without staging or committing;
- optionally opens a file and line through a loopback control endpoint.

It does not execute commands, write files, or send messages automatically.
