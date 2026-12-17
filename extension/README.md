# DSH Code Server Bridge

The extension runs inside code-server's extension host. It:

- sends the active editor selection (or the current line when there is no selection) to the DSH plugin's loopback event endpoint;
- optionally opens a file and line through a loopback control endpoint.

It does not execute commands, write files, or send messages automatically.
