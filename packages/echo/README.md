# @midscene/echo

Visual localization protocol, schemas, matching utilities, and skills for Midscene Echo (Beta).

> **Note:** Midscene Echo is currently in beta and its APIs or protocols may change.

See https://www.midscenejs.com/ for details.

## Match results and custom transports

`matchEcho()` and custom transports use `rawContent` for the unparsed assistant
message text (`choices[0].message.content`), rather than the complete HTTP or Chat
Completions response. `matchEcho()` parses that text into the matching result and
also retains the original text.

The optional `usage` field uses the OpenAI Chat Completions format. The built-in
HTTP transport returns it unchanged, including `prompt_tokens_details` and
`completion_tokens_details`. Custom transports can return the OpenAI SDK's
`completion.usage` directly. Midscene-specific reporting metadata belongs in the
consumer's integration layer.

## License

Midscene is MIT licensed.
