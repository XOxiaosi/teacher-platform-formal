"""Run one authenticated teaching turn using TencentCloud's Octop Harness."""

import asyncio
import contextlib
import json
import re
import sys
from importlib.metadata import version
from pathlib import Path


WIRE = sys.stdout


def send(frame):
    WIRE.write(json.dumps(frame, ensure_ascii=False) + "\n")
    WIRE.flush()


async def main():
    from langchain_core.callbacks import AsyncCallbackHandler
    from langchain_core.tools import StructuredTool
    from octop_harness import ChatRequest, HarnessAgent, HarnessAgentConfig, ModelConfig, ProviderConfig
    from octop_harness.llm.factory import ChatModelFactory
    from octop_harness.messages import extract_call_response

    if version("octop-harness") != "1.0.14":
        raise RuntimeError("Unexpected Octop Harness version")
    request = json.loads(sys.stdin.readline())
    credential = Path(sys.argv[1]).read_text(encoding="utf-8-sig")
    match = re.search(r"^DEEPSEEK_API_KEY\s*=\s*([^\r\n]+)", credential, re.MULTILINE)
    key = (match.group(1) if match else credential).strip().strip("\"'")
    if not re.fullmatch(r"sk-[A-Za-z0-9_-]{16,}", key):
        raise ValueError("Invalid DeepSeek credential")

    wire_lock = asyncio.Lock()

    async def exchange(frame):
        async with wire_lock:
            send(frame)
            result = json.loads(await asyncio.to_thread(sys.stdin.readline))
            if not result["ok"]:
                raise RuntimeError("Teaching platform stopped the turn")
            return result.get("value")

    class Usage(AsyncCallbackHandler):
        # A rejected reservation must stop the call before sending it to DeepSeek.
        raise_error = True

        def __init__(self):
            self.calls = 0
            self.pending = {}

        async def on_chat_model_start(self, serialized, messages, *, run_id, **kwargs):
            if self.calls >= 12 or self.pending:
                raise RuntimeError("Octop model call limit exceeded")
            self.calls += 1
            await exchange({"type": "budget_reserve", "callId": self.calls})
            self.pending[run_id] = self.calls

        async def settle(self, run_id, usage):
            call_id = self.pending.pop(run_id, None)
            if call_id is not None:
                await exchange({"type": "budget_settle", "callId": call_id, "usage": usage})

        async def on_llm_end(self, response, *, run_id, **kwargs):
            message = getattr(response.generations[0][0], "message", None) if response.generations and response.generations[0] else None
            metadata = getattr(message, "usage_metadata", None)
            usage = None
            if isinstance(metadata, dict) and "input_tokens" in metadata and "output_tokens" in metadata:
                usage = {"promptTokens": metadata["input_tokens"], "completionTokens": metadata["output_tokens"]}
                cached = (metadata.get("input_token_details") or {}).get("cache_read")
                if isinstance(cached, int):
                    usage["cacheHitTokens"] = cached
            await self.settle(run_id, usage)

        async def on_llm_error(self, error, *, run_id, **kwargs):
            await self.settle(run_id, None)

    class BudgetedChatModelFactory(ChatModelFactory):
        def get_chat_model(self, model_ref, *, max_retries=None):
            # The usage callback reserves once per model invocation. An SDK
            # resend would reuse that reservation without a separate charge bound.
            return super().get_chat_model(model_ref, max_retries=0)

    def teaching_tool(definition):
        async def invoke(**arguments):
            result = await exchange({"type": "tool", "name": definition["name"], "arguments": arguments})
            return json.dumps(result, ensure_ascii=False)

        return StructuredTool.from_function(
            coroutine=invoke, name=definition["name"].replace(".", "_"),
            description=definition["description"], args_schema=definition["parameters"],
        )

    tools = [teaching_tool(item) for item in request["tools"]]
    model_id = request["model"]
    provider = ProviderConfig(id="deepseek", api_key=key, base_url="https://api.deepseek.com/v1",
                              models=[ModelConfig(id=model_id, thinking=False)])
    config = HarnessAgentConfig(
        name="teacher-platform", system_prompt=request["prompt"], workspace_dir=Path.cwd(),
        providers=[provider], default_model="deepseek/" + model_id, tools=tools,
        backend="state", checkpointer=False, session_log_enabled=False,
        # Teacher memory is the authorized platform tool, including source invalidation.
        memory_enabled=False, memory_jsonl_enabled=False, subagents_auto_load=False,
        model_retry_enabled=False, ask_user_enabled=False, todos_enabled=False,
    )
    model_factory = BudgetedChatModelFactory([provider], agent_config=config)
    try:
        async with HarnessAgent(config, model_factory=model_factory) as agent:
            reply = await agent.call(ChatRequest(
                messages=request["message"], thread_id=request["sessionId"], skills=[],
                allowed_tools=[tool.name for tool in tools], callbacks=[Usage()], recursion_limit=120,
                configurable={"max_input_tokens": request["maxInputTokens"],
                              "model_settings": {"max_tokens": request["maxOutputTokens"]}},
            ))
            send({"type": "result", "reply": extract_call_response(reply)})
    finally:
        await model_factory.aclose()


if __name__ == "__main__":
    try:
        with contextlib.redirect_stdout(sys.stderr):
            asyncio.run(main())
    except Exception as error:
        # SDK exceptions may include provider headers or teaching material.
        hint = getattr(error, "status_code", None)
        send({"type": "error", "category": type(error).__name__, "status": hint if isinstance(hint, int) else None})
        sys.exit(1)
