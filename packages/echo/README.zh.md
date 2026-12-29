# @midscene/echo

Midscene Echo 的视觉定位协议、类型、匹配工具和 skills（Beta）。

> **注意：** Midscene Echo 目前处于 Beta 阶段，API 或协议可能发生变化。

详情请参阅 https://www.midscenejs.com/。

## 匹配结果与自定义 transport

`matchEcho()` 和自定义 transport 使用 `rawContent` 表示尚未解析的模型消息文本
（`choices[0].message.content`），而不是完整的 HTTP 或 Chat Completions 响应。
`matchEcho()` 将这段文本解析成匹配结果，同时保留原始文本。

可选的 `usage` 字段采用 OpenAI Chat Completions 格式。内置 HTTP transport 原样
返回该字段，包括 `prompt_tokens_details` 和 `completion_tokens_details`。
自定义 transport 可以直接返回 OpenAI SDK 的 `completion.usage`。
Midscene 特有的报告元数据由使用者的集成层负责处理。

## 许可证

Midscene 使用 MIT 许可证。
