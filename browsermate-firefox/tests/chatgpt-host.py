"""Offline native protocol tests. No network, sign-in or credentials."""
import runpy
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

host = runpy.run_path(str(Path(__file__).parents[1]/"native/chatgpt.py"))
request = dict(op="turn", model="gpt-test", instructions="Act", text="Page", actions=["click","done"])


class HostTest(unittest.TestCase):
    def test_setup_check_never_requests_login_or_a_turn(self):
        for account in [None, {"type":"chatgpt","planType":"private"}]:
            server = Mock()
            server.call.side_effect = [{}, {"account":account}]
            self.assertEqual(host["handle"](server, {"op":"check"}), {"ok":True})
            self.assertEqual([call.args[0] for call in server.call.call_args_list],
                             ["initialize","account/read"])
            self.assertFalse(server.call.call_args.args[1]["refreshToken"])

    def test_status_can_prime_process_without_starting_an_inference(self):
        server = Mock()
        account = {"account":{"type":"chatgpt"}}
        thread = dict(id="isolated", ephemeral=True, modelProvider="openai", model="gpt-test")
        server.call.side_effect = [{}, account,
            {"data":[dict(model="gpt-test",displayName="Test")]}, account,
            {"isolatedDynamicTools":True,"thread":thread},{"turn":{"id":"one"}}]
        server.event.side_effect = [
            ("item/completed",{"turnId":"one","item":{"type":"agentMessage","text":"Result"}}),
            ("turn/completed",{"turn":{"id":"one","status":"completed"}})]
        emit = Mock()
        with patch.dict(host["serve"].__globals__, emit=emit, receive=Mock(return_value=dict(request,timing=True))):
            host["serve"](server,dict(op="status",reuse=True))
        self.assertTrue(emit.call_args_list[0].args[0]["reuse"])
        self.assertEqual(emit.call_args.args[0]["text"],"Result")
        self.assertGreaterEqual(emit.call_args.args[0]["setupMs"],0)
        self.assertEqual([call.args[0] for call in server.call.call_args_list],
                         ["initialize","account/read","model/list","account/read","thread/start","turn/start"])

    def test_status_connection_checks_model_and_account_again(self):
        for model,reason in [("gpt-other","Unexpected"),("gpt-test","billing")]:
            server = Mock()
            server.call.side_effect = [{},{"account":{"type":"chatgpt"}},
                {"data":[dict(model="gpt-test",displayName="Test")]},{"account":{"type":"apiKey"}}]
            with patch.dict(host["serve"].__globals__, emit=Mock(), receive=Mock(return_value=dict(request,model=model))):
                with self.assertRaisesRegex(host["Problem"],reason):
                    host["serve"](server,dict(op="status",reuse=True))
            self.assertFalse(any(c.args[0]=="turn/start" for c in server.call.call_args_list))

    def test_task_process_reuses_initialization_but_isolates_decisions(self):
        s = Mock()
        account = {"account":{"type":"chatgpt"}}
        thread = dict(ephemeral=True, modelProvider="openai", model="gpt-test")
        responses, events = [{}], []
        for key in ("a", "b"):
            responses.extend([account, {"isolatedDynamicTools":True, "thread":dict(thread, id=key)},
                              {"turn":{"id":key}}])
            events.extend([("item/completed", {"turnId":key, "item":{"type":"agentMessage", "text":key}}),
                           ("turn/completed", {"turn":{"id":key, "status":"completed"}})])
        s.call.side_effect = responses
        s.event.side_effect = events
        emit = Mock()
        with patch.dict(host["serve"].__globals__, receive=Mock(return_value=dict(request, text="Second task", high=True)), emit=emit):
            host["serve"](s, dict(request, text="First task", reuse=True, low=True, nextAction=True, maxNext=5))
        self.assertEqual([c.args[0] for c in emit.call_args_list], [{"text":"a", "reuse":True}, {"text":"b"}])
        self.assertEqual([c.args[0] for c in s.call.call_args_list],
                         ["initialize"] + ["account/read", "thread/start", "turn/start"] * 2)
        turns = [c.args[1] for c in s.call.call_args_list if c.args[0]=="turn/start"]
        self.assertEqual([(t["threadId"], t["effort"]) for t in turns], [("a","low"), ("b","high")])
        self.assertEqual([t["input"] for t in turns], [[{"type":"text","text":name}] for name in ("First task","Second task")])
        self.assertEqual(turns[0]["outputSchema"]["properties"]["next"]["maxItems"], 5)
        self.assertNotIn("next", turns[1]["outputSchema"]["properties"])
        self.assertTrue(all(t["serviceTierForTurn"] == "default" for t in turns))

    def test_reused_connection_refuses_changed_billing(self):
        s = Mock()
        s.call.side_effect = [{}, {"account":{"type":"chatgpt"}}, {"account":{"type":"apiKey"}}]
        run = Mock(return_value={"text":"Result"})
        with patch.dict(host["serve"].__globals__, receive=Mock(return_value=request), emit=Mock(), run_turn=run):
            with self.assertRaisesRegex(host["Problem"], "billing"):
                host["serve"](s, dict(request, reuse=True))
        self.assertEqual(run.call_count, 1)

    def test_refuse_api_billing(self):
        s = Mock()
        s.call.side_effect = [{}, {"account":{"type":"apiKey"}}]
        with self.assertRaisesRegex(host["Problem"], "billing"):
            host["handle"](s, request)
        self.assertEqual(s.call.call_count, 2)

    def test_tools_required_to_be_isolated(self):
        s = Mock()
        s.call.return_value = {"thread":{}}
        with self.assertRaisesRegex(host["Problem"], "isolated"):
            host["run_turn"](s, request)
        self.assertEqual(s.call.call_count, 1)

    def test_structured_turn(self):
        s = Mock()
        thread = dict(id="1", ephemeral=True, modelProvider="openai", model="gpt-test")
        s.call.side_effect = [{"isolatedDynamicTools": True, "thread": thread}, {"turn":{"id":"2"}}]
        s.event.side_effect = [
            ("item/completed", {"turnId":"2","item":{"type":"agentMessage","phase":"commentary","text":"Wait"}}),
            ("item/completed", {"turnId":"2","item":{"type":"agentMessage","text":"Result"}}),
            ("turn/completed", {"turn":{"id":"2","status":"completed"}})]
        self.assertEqual(host["run_turn"](s, request), {"text":"Result"})
        config = s.call.call_args_list[0].args[1]
        self.assertTrue(config["isolatedDynamicTools"])
        self.assertFalse(config["allowProviderModelFallback"])
        self.assertEqual(config["environments"], [])
        self.assertEqual(s.call.call_args.args[1]["outputSchema"]["properties"]["action"]["enum"],["click","done"])
        self.assertEqual(s.call.call_args.args[1]["serviceTierForTurn"],"default")

    def test_priority_and_followup_schema_are_limited_to_opted_in_task_turns(self):
        for task in (True,False):
            s = Mock()
            model = "gpt-6.3-astra"
            thread = dict(id="1", ephemeral=True, modelProvider="openai", model=model)
            s.call.side_effect = [{"isolatedDynamicTools":True,"thread":thread},{"turn":{"id":"2"}}]
            s.event.side_effect = [
                ("item/completed",{"turnId":"2","item":{"type":"agentMessage","text":"Result"}}),
                ("turn/completed",{"turn":{"id":"2","status":"completed"}})]
            host["run_turn"](s, dict(request, model=model, actions=["plan","ask_user"] if task else None,
                                     low=True,fast=True,nextAction=True))
            params = s.call.call_args.args[1]
            if task:
                self.assertEqual(params["serviceTierForTurn"],"priority")
                self.assertEqual(params["effort"],"low")
                schema = params["outputSchema"]
                self.assertIn("next",schema["required"])
                self.assertEqual(schema["properties"]["next"]["maxItems"], 1)
                child = schema["properties"]["next"]["items"]
                self.assertEqual(child["properties"]["action"]["enum"],["click","type","select"])
                self.assertFalse(child["additionalProperties"])
                self.assertEqual(set(child["required"]),set(child["properties"]))
                self.assertNotIn("next",child["required"])
            else:
                self.assertFalse({"serviceTierForTurn","outputSchema","effort"} & params.keys())

    def test_only_confirmed_transient_failures_allow_retries(self):
        for reason in ("serverOverloaded", "internalServerError", "usageLimitExceeded", "unauthorized", "unknown"):
            s = Mock()
            thread = dict(id="1", ephemeral=True, modelProvider="openai", model="gpt-test")
            s.call.side_effect = [{"isolatedDynamicTools":True, "thread":thread}, {"turn":{"id":"2"}}]
            end = dict(id="2", status="failed", error=dict(codexErrorInfo=reason))
            s.event.return_value = ("turn/completed", {"turn":end})
            if reason in ("serverOverloaded", "internalServerError"):
                self.assertTrue(host["run_turn"](s, request)["retryable"])
            else:
                with self.assertRaises(host["Problem"]):
                    host["run_turn"](s, request)

    def test_model_list(self):
        s = Mock()
        s.call.return_value={"data":[dict(model="gpt-test", displayName="GPT", inputModalities=["image"],
                                          supportedReasoningEfforts=[{"reasoningEffort":"low"}]),
                                     dict(model="gpt-hidden",hidden=True),dict(model="other")]}
        self.assertEqual([(m["id"], m["low"]) for m in host["models"](s)],[("gpt-test", True)])

    def test_routine_effort_is_limited_to_advertised_options(self):
        for levels, expected in [([],None), (["medium"],None), (["low","high"],"low"),
                                 (["low","minimal"],"minimal"), (["minimal","none","low"],"none")]:
            s = Mock()
            s.call.return_value = {"data":[dict(model="gpt-test",displayName="GPT",
                supportedReasoningEfforts=[{"reasoningEffort":r} for r in levels])]}
            effort = host["models"](s)[0]["routineEffort"]
            self.assertEqual(effort, expected)
            thread = dict(id="1", ephemeral=True, modelProvider="openai", model="gpt-test")
            s.call.side_effect = [{"isolatedDynamicTools":True,"thread":thread},{"turn":{"id":"2"}}]
            s.event.side_effect = [
                ("item/completed",{"turnId":"2","item":{"type":"agentMessage","text":"Done"}}),
                ("turn/completed",{"turn":{"id":"2","status":"completed"}})]
            host["run_turn"](s,dict(request,routineEffort=effort,low="low" in levels))
            self.assertEqual(s.call.call_args.args[1].get("effort"), expected)

    def test_fast_only_for_advertised_priority(self):
        s = Mock()
        s.call.return_value = {"data":[dict(model="gpt-6.3-astra",displayName="Astra",serviceTiers=[{"id":"priority"}]),
                                       dict(model="gpt-test",displayName="Other",serviceTiers=[{"id":"unrelated"}]),
                                       dict(model="gpt-old",displayName="Older")]}
        self.assertEqual([m["fast"] for m in host["models"](s)],[True,False,False])


if __name__ == "__main__":
    unittest.main()
