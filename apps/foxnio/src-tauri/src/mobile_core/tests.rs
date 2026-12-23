use super::{storage::build_tree, EmbeddedOmpCore};
use axum::{
    body::{to_bytes, Body},
    http::{HeaderMap, Request, StatusCode},
    routing::{get, post},
    Json, Router,
};
use serde_json::{json, Value};
use std::{fs, path::PathBuf, sync::Arc, time::Duration};
use tokio::{sync::mpsc, time::timeout};
use tower::ServiceExt;
use uuid::Uuid;

struct App {
    dir: PathBuf,
    core: Arc<EmbeddedOmpCore>,
}

impl App {
    fn new() -> Self {
        let dir = std::env::temp_dir().join(format!("foxnio-test-{}", Uuid::new_v4()));
        let core = EmbeddedOmpCore::new(dir.clone(), reqwest::Client::new()).unwrap();
        Self { dir, core }
    }

    fn reopen(&mut self) {
        self.core = EmbeddedOmpCore::new(self.dir.clone(), reqwest::Client::new()).unwrap();
    }

    async fn request(&self, method: &str, path: &str, body: Value, status: u16) -> Value {
        let req = Request::builder()
            .method(method)
            .uri(format!("/api/{path}"))
            .header("Content-Type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        let res = self.core.router().oneshot(req).await.unwrap();
        assert_eq!(res.status(), status, "{method} {path}");
        let bytes = to_bytes(res.into_body(), 1 << 20).await.unwrap();
        if status == 204 {
            assert!(bytes.is_empty());
            return Value::Null;
        }
        serde_json::from_slice(&bytes).unwrap()
    }

    async fn get(&self, path: &str) -> Value {
        self.request("GET", path, Value::Null, 200).await
    }

    async fn command(&self, id: &str, cmd: Value) -> Value {
        self.request("POST", &format!("agent/{id}"), cmd, 200).await["data"].take()
    }
}

impl Drop for App {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.dir).unwrap();
    }
}

#[tokio::test]
async fn default_model_memory_and_preferences_survive_restart_and_bad_edits() {
    let mut app = App::new();
    let cwd = app.get("fox/workspace").await["cwd"].clone();
    assert_ne!(cwd, app.core.default_cwd_string());
    assert!(!app.get("projects").await["projects"]
        .as_array()
        .unwrap()
        .iter()
        .any(|p| p["path"] == cwd));
    app.request(
        "PUT",
        "fox/memory",
        json!({"content":"FOX private note"}),
        200,
    )
    .await;
    app.request(
        "PUT",
        "fox/memory",
        json!({"content":"界".repeat(22000)}),
        400,
    )
    .await;
    app.request(
        "PUT",
        "models-config",
        json!({"providers":{"demo":{
            "auth":"none", "api":"openai-completions", "baseUrl":"http://localhost/v1",
            "models":[{"id":"swift"}, {"id":"accurate", "reasoning":true,"input":["text","image"]}]
        }}}),
        200,
    )
    .await;
    app.request(
        "PUT",
        "omp-settings",
        json!({"settings":{"theme":"dark", "defaultThinkingLevel":"medium"}}),
        200,
    )
    .await;
    app.request(
        "PUT",
        "model-roles",
        json!({"roles":{"default":"not/available, demo/accurate:high"}}),
        200,
    )
    .await;
    app.request(
        "PUT",
        "web-settings",
        json!({"composerVisibleModels":["demo:swift", "demo:swift"]}),
        200,
    )
    .await;
    app.request(
        "PUT",
        "web-settings",
        json!({"composerVisibleModels":[1]}),
        400,
    )
    .await;
    app.reopen();
    assert_eq!(
        app.get("omp-settings").await["settings"],
        json!({"theme":"dark", "defaultThinkingLevel":"medium"})
    );
    assert_eq!(
        app.get("web-settings").await["composerVisibleModels"],
        json!(["demo:swift"])
    );
    assert_eq!(app.get("fox/memory").await["content"], "FOX private note");
    let models = app.get("models").await;
    assert_eq!(models["defaultModel"]["modelId"], "accurate");
    assert_eq!(models["modelList"][1]["supportsVision"], true);

    for (model, expected) in [("accurate", "medium"), ("swift", "off")] {
        let created = app
            .request(
                "POST",
                "agent/new",
                json!({
                    "type":"ensure_session", "provider":"demo", "modelId":model
                }),
                200,
            )
            .await;
        let id = created["sessionId"].as_str().unwrap();
        let state = app.command(id, json!({"type":"get_state"})).await;
        assert_eq!(state["configuredThinkingLevel"], expected);
    }

    for (dir, personal) in [(cwd, true), (json!(app.core.default_cwd_string()), false)] {
        let created = app
            .request(
                "POST",
                "agent/new",
                json!({"type":"ensure_session","cwd":dir}),
                200,
            )
            .await;
        let id = created["sessionId"].as_str().unwrap();
        let state = app.command(id, json!({"type":"get_state"})).await;
        assert_eq!(state["configuredThinkingLevel"], "high");
        assert_eq!(
            state["systemPrompt"]
                .as_str()
                .unwrap()
                .contains("FOX private note"),
            personal
        );
        app.command(id, json!({"type":"set_thinking_level","level":"auto"}))
            .await;
        app.reopen();
        let context = app.get(&format!("sessions/{id}/context?sync=1")).await;
        assert_eq!(context["context"]["configuredThinkingLevel"], "auto");
    }
    fs::write(app.core.storage.web_settings_path(), "[]").unwrap();
    app.request(
        "PUT",
        "web-settings",
        json!({"composerVisibleModels":null}),
        400,
    )
    .await;
    assert_eq!(
        fs::read_to_string(app.core.storage.web_settings_path()).unwrap(),
        "[]"
    );
}

#[tokio::test]
async fn search_and_history_follow_the_active_leaf_and_keep_entry_ids() {
    let app = App::new();
    let storage = &app.core.storage;
    let sid = storage
        .create_session(&storage.default_cwd, None, None, None, Some("Plan"), None)
        .unwrap();
    let add = |entry| storage.append_entry(&sid, entry).unwrap();
    let user = add(
        json!({"type":"message","message":{"role":"user","content":"项目进展 Welcome home","timestamp":1}}),
    );
    let assistant = add(
        json!({"type":"message","message":{"role":"assistant","content":[
        {"type":"thinking","thinking":"hidden"},{"type":"text","text":"项目答复 项目记录"}],"timestamp":2}}),
    );
    let branch = add(
        json!({"type":"message","parentId":user, "activeLeafId":assistant,
        "message":{"role":"assistant","content":"unrelated"}}),
    );
    add(json!({"type":"custom","customType":"usage","activeLeafId":assistant}));
    let loaded = storage.load_session(&sid).unwrap();
    assert_eq!(loaded.context.entry_ids, [user.clone(), assistant.clone()]);
    assert_eq!(loaded.leaf_id.as_deref(), Some(assistant.as_str()));
    let result = app.get("sessions/search?q=plan%20%E9%A1%B9%E7%9B%AE").await;
    assert!(result["scores"][&sid].as_f64().unwrap() > 100.0);
    for q in ["unrelated", "hidden", "%22home%20Welcome%22"] {
        assert_eq!(
            app.get(&format!("sessions/search?q={q}")).await["scores"],
            json!({})
        );
    }
    for q in ["%22welcome%20HOME%22", "welcomx"] {
        assert!(app.get(&format!("sessions/search?q={q}")).await["scores"][&sid].is_number());
    }
    let matches = app
        .get(&format!(
            "sessions/{sid}/matches?q=%E9%A1%B9%E7%9B%AE&limit=2"
        ))
        .await;
    assert_eq!(matches["total"], 3);
    assert_eq!(matches["matches"][0]["entryId"], assistant);
    assert_eq!(matches["matches"][1]["ordinal"], 1);
    let context = format!("sessions/{sid}/context");
    let older = app.get(&format!("{context}?leafId={branch}&sync=1")).await;
    assert_eq!(older["context"]["entryIds"], json!([user, branch]));
    assert!(older["live"].is_null());
    for (query, error) in [
        ("sync=1&limit=0", "invalid_sync_limit"),
        ("sync=1&cursor=%7B%7D", "invalid_sync_cursor"),
        ("boundary=1&leafId=bad", "invalid_boundary_options"),
    ] {
        assert_eq!(
            app.request("GET", &format!("{context}?{query}"), Value::Null, 400)
                .await["code"],
            error
        );
    }
    let end = add(json!({"type":"message","message":{"role":"user","content":"next"}}));
    let loaded = storage.load_session(&sid).unwrap();
    assert_eq!(loaded.context.entry_ids, [user, assistant, end]);
    let tree = build_tree(&loaded.raw_entries);
    assert_eq!(tree[0].entry["type"], "session_info");
    let fork = &tree[0].children[0];
    assert_eq!(fork.entry["id"], loaded.context.entry_ids[0]);
    assert_eq!(fork.children.len(), 2);
}

#[tokio::test]
async fn outbox_deduplicates_and_stop_restores_native_queue_before_response_headers() {
    let mut app = App::new();
    let (tx, mut rx) = mpsc::unbounded_channel();
    let provider = Router::new().route(
        "/v1/chat/completions",
        post(move |Json(input): Json<Value>| {
            let tx = tx.clone();
            async move {
                tx.send(input).unwrap();
                std::future::pending::<()>().await
            }
        }),
    );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1", listener.local_addr().unwrap());
    let task = tokio::spawn(async move { axum::serve(listener, provider).await.unwrap() });
    app.request("PUT","models-config",json!({"providers":{"demo":{
        "auth":"none","baseUrl":url,"api":"openai-completions","models":[{"id":"local","reasoning":true}]
    }}}),200).await;
    let created = app
        .request(
            "POST",
            "agent/new",
            json!({"type":"ensure_session","thinkingLevel":"high"}),
            200,
        )
        .await;
    let sid = created["sessionId"].as_str().unwrap();
    let scope = app.get(&format!("sessions/{sid}/state")).await["outboxScope"].clone();
    let image = json!({"type":"image","mimeType":"image/png","data":"AA=="});
    let prompt = json!({"type":"outbox_add","mode":"prompt","scope":scope,"id":"first","message":"hello","images":[image]});
    let mut invalid = prompt.clone();
    invalid["scope"] = json!("different-install");
    assert_eq!(
        app.request("POST", &format!("agent/{sid}"), invalid, 409)
            .await["code"],
        "outbox_scope_changed"
    );
    app.command(sid, prompt.clone()).await;
    let sent = timeout(Duration::from_secs(3), rx.recv())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(sent["reasoning_effort"], "high");
    assert_eq!(
        sent["messages"][1]["content"][1]["image_url"]["url"],
        "data:image/png;base64,AA=="
    );
    let follow = json!({"type":"outbox_add","mode":"followUp","scope":scope,"id":"second","message":"next","images":[image]});
    for cmd in [&prompt, &follow, &follow] {
        app.command(sid, cmd.clone()).await;
    }
    let status = app.command(sid,json!({"type":"get_client_message_status","clientMessageIds":["first","second","unknown"]})).await;
    assert_eq!(status["persistedClientMessageIds"], json!(["first"]));
    assert_eq!(
        status["queuedMessages"]["clientMessageIds"]["followUp"],
        json!(["second"])
    );
    assert_eq!(status["unresolvedClientMessageIds"], json!(["unknown"]));
    let promoted = app
        .command(
            sid,
            json!({"type":"promote_queued_message","message":"next"}),
        )
        .await;
    assert_eq!(promoted["promoted"], true);
    let restored = app
        .command(sid, json!({"type":"abort_and_restore_queue"}))
        .await;
    assert_eq!(
        restored["steering"][0],
        json!({"text":"next","images":[image]})
    );
    timeout(Duration::from_secs(2), async {
        while app
            .core
            .agent
            .get_live(sid)
            .unwrap()
            .state
            .lock()
            .unwrap()
            .is_running
        {
            tokio::task::yield_now().await;
        }
    })
    .await
    .unwrap();
    app.reopen();
    assert_eq!(app.core.storage.outbox_scope, scope);
    assert_eq!(
        app.command(sid, follow).await["entry"]["settlement"],
        "none"
    );
    assert_eq!(
        app.command(sid, prompt).await["entry"]["settlement"],
        "native"
    );
    assert_eq!(
        app.core
            .storage
            .load_session(sid)
            .unwrap()
            .context
            .messages
            .len(),
        1
    );
    assert!(rx.try_recv().is_err());
    task.abort();
}

#[tokio::test]
async fn usage_counts_original_completions_once_and_never_returns_prompt_content() {
    let app = App::new();
    let storage = &app.core.storage;
    let message = json!({
        "role":"assistant", "provider":"demo", "model":"chosen", "timestamp":2000,
        "content":[{"type":"text","text":"private text"}],
        "usage":{"input":20,"output":7,"reasoning":4,"cacheRead":10,"cacheWrite":2,"totalTokens":39}
    });
    let sid = storage
        .create_session(&storage.default_cwd, None, None, None, None, None)
        .unwrap();
    storage
        .append_entry(&sid, json!({"type":"message","message":message}))
        .unwrap();
    storage
        .create_session(
            &storage.default_cwd,
            None,
            None,
            None,
            None,
            Some((&sid, &[message])),
        )
        .unwrap();
    let report = app.get("usage?from=2000&to=2000").await;
    assert_eq!(report["transcriptsScanned"], 2);
    assert_eq!(report["sessions"].as_array().unwrap().len(), 1);
    assert_eq!(report["sessions"][0]["id"], sid);
    assert!(!report.to_string().contains("private text"));
    let record = &report["sessions"][0]["records"][0];
    assert_eq!(record["totalTokens"], 39);
    assert_eq!(record["cacheRead"], 10);
    assert_eq!(record["reasoning"], 4);
    assert_eq!(app.get("usage?from=2001").await["sessions"], json!([]));
    assert_eq!(app.get("usage?to=1999").await["sessions"], json!([]));
}

#[tokio::test]
async fn archive_restore_preserves_the_transcript_and_never_overwrites_an_active_session() {
    let mut app = App::new();
    let sid = app
        .core
        .storage
        .create_session(
            &app.core.storage.default_cwd,
            None,
            None,
            None,
            Some("Work"),
            None,
        )
        .unwrap();
    assert_eq!(app.get("sessions").await["sessions"][0]["messageCount"], 0);
    let entry = app
        .core
        .storage
        .append_entry(
            &sid,
            json!({
                "type":"message","message":{"role":"user","content":"Keep this"}
            }),
        )
        .unwrap();
    let list = app.get("sessions").await;
    assert_eq!(list["sessions"][0]["messageCount"], 1);
    assert_eq!(list, app.get("sessions").await);
    assert!(app.core.storage.rename_session(&sid, "Renamed").unwrap());
    assert_eq!(app.get("sessions").await["sessions"][0]["name"], "Renamed");
    let path = format!("sessions/{sid}");
    app.core.agent.ensure_live(&sid).unwrap();
    app.request("POST", &format!("{path}/archive"), Value::Null, 200)
        .await;
    assert!(app.core.agent.get_live(&sid).is_none());
    assert!(app.core.storage.load_session(&sid).is_none());
    assert_eq!(app.get("sessions").await["sessions"], json!([]));
    app.reopen();
    let archives = app.get("sessions/archive").await;
    let record = &archives["archives"][0];
    assert_eq!(record["id"], sid);
    assert_eq!(record["firstMessage"], "Keep this");
    let restore = json!({"key":record["key"],"hostId":"local"});
    app.request("POST", "sessions/archive", json!({"key":"../bad"}), 400)
        .await;
    let restored = app
        .request("POST", "sessions/archive", restore.clone(), 200)
        .await;
    assert_eq!(restored["sessionId"], sid);
    assert_eq!(app.get("sessions").await["sessions"][0]["name"], "Renamed");
    app.request("POST", "sessions/archive", restore, 404).await;
    let detail = app.get(&format!("{path}/context")).await;
    assert_eq!(detail["entryIds"], json!([entry]));
    assert_eq!(app.get("sessions/archive").await["archives"], json!([]));
    app.request("DELETE", &path, Value::Null, 200).await;
    assert_eq!(app.get("sessions").await["sessions"], json!([]));
}

#[tokio::test]
async fn session_pins_keep_order_on_restart_and_are_forgotten_on_archive_or_delete() {
    let mut app = App::new();
    let make = || app.request("POST", "agent/new", json!({"type":"ensure_session"}), 200);
    let a = make().await["sessionId"].as_str().unwrap().to_owned();
    let b = make().await["sessionId"].as_str().unwrap().to_owned();
    let first = format!("sessions/{a}");
    let second = format!("sessions/{b}");
    app.request("PATCH", &first, json!({"pinned":true}), 200)
        .await;
    app.request("PATCH", &second, json!({"pinned":true,"pinBefore":a}), 200)
        .await;
    app.request(
        "PATCH",
        &first,
        json!({"name":"Renamed","pinned":true}),
        200,
    )
    .await;
    app.reopen();
    let list = app.get("sessions").await;
    assert_eq!(list["pinnedSessionIds"], json!([b, a]));
    assert_eq!(app.get(&first).await["info"]["name"], "Renamed");
    app.request(
        "PATCH",
        &second,
        json!({"pinned":true,"pinBefore":null}),
        200,
    )
    .await;
    assert_eq!(app.get("sessions").await["pinnedSessionIds"], json!([a, b]));
    for body in [
        json!({"pinned":"true"}),
        json!({"pinned":false,"pinBefore":a}),
        json!({"pinned":true,"pinBefore":""}),
        json!({"pinned":false,"name":""}),
    ] {
        app.request("PATCH", &second, body, 400).await;
    }
    app.request("PATCH", "sessions/missing", json!({"pinned":true}), 404)
        .await;
    app.request("PATCH", &first, json!({"pinned":false}), 200)
        .await;
    assert_eq!(app.get("sessions").await["pinnedSessionIds"], json!([b]));
    app.request("PATCH", &first, json!({"pinned":true}), 200)
        .await;
    app.request("POST", &format!("{second}/archive"), Value::Null, 200)
        .await;
    let archives = app.get("sessions/archive").await;
    app.request(
        "POST",
        "sessions/archive",
        json!({"key":archives["archives"][0]["key"]}),
        200,
    )
    .await;
    assert_eq!(app.get("sessions").await["pinnedSessionIds"], json!([a]));
    app.request("DELETE", &first, Value::Null, 200).await;
    app.reopen();
    assert_eq!(app.get("sessions").await["pinnedSessionIds"], json!([]));
}

#[tokio::test]
async fn editing_and_forking_keep_previous_history_without_replaying_the_original_queue() {
    let mut app = App::new();
    let created = app.request("POST", "agent/new", json!({
        "type":"ensure_session", "provider":"demo", "modelId":"model", "thinkingLevel":"high"
    }), 200).await;
    let id = created["sessionId"].as_str().unwrap();
    let mut entries = Vec::new();
    for (role, text) in [
        ("user", "First"),
        ("assistant", "Hello"),
        ("user", "Original"),
        ("assistant", "World"),
    ] {
        let msg =
            json!({ "role":role, "content":[{"type":"text","text":text}], "clientMessageId":text });
        entries.push(
            app.core
                .storage
                .append_entry(id, json!({"type":"message", "message":msg}))
                .unwrap(),
        );
    }
    let session = format!("sessions/{id}/context");
    let cmd_path = format!("agent/{id}");
    for command in ["edit_message", "fork"] {
        for target in [&entries[1][..], "unknown"] {
            app.request(
                "POST",
                &cmd_path,
                json!({"type":command, "entryId":target}),
                400,
            )
            .await;
        }
    }
    let fork = app
        .command(id, json!({"type":"fork","entryId":entries[2]}))
        .await;
    assert_eq!(fork["text"], "Original");
    let new_id = fork["newSessionId"].as_str().unwrap();
    assert_ne!(new_id, id);
    let copy = app.get(&format!("sessions/{new_id}/context")).await;
    assert_eq!(copy["messages"].as_array().unwrap().len(), 2);
    assert_eq!(copy["messages"][0]["content"][0]["text"], "First");
    assert!(copy["messages"][0].get("clientMessageId").is_none());
    assert_eq!(copy["model"]["modelId"], "model");
    assert_eq!(copy["configuredThinkingLevel"], "high");
    assert_eq!(app.get(&session).await["entryIds"], json!(entries));

    let cloned = app
        .command(id, json!({"type":"fork","entryId":entries[3],"clone":true}))
        .await;
    let clone_id = cloned["newSessionId"].as_str().unwrap();
    let history = app.get(&format!("sessions/{clone_id}")).await;
    assert_eq!(history["info"]["parentSessionId"], id);
    assert_eq!(history["context"]["messages"].as_array().unwrap().len(), 4);
    assert_eq!(
        history["context"]["messages"][3]["content"][0]["text"],
        "World"
    );
    assert!(!history["context"]["messages"]
        .to_string()
        .contains("clientMessageId"));
    let blocked = app
        .request("POST", &format!("sessions/{id}/archive"), Value::Null, 409)
        .await;
    assert_eq!(blocked["code"], "session_has_children");

    let edit = app
        .command(id, json!({"type":"edit_message","entryId":entries[2]}))
        .await;
    assert_eq!(edit["cancelled"], false);
    assert_eq!(edit["sessionId"], id);
    assert!(edit["leafId"].is_string());
    app.reopen();
    assert_eq!(app.get(&session).await["entryIds"], json!(entries[..2]));
    let revision = app
        .core
        .storage
        .append_entry(
            id,
            json!({
                "type":"message", "message":{"role":"user","content":"Revised"}
            }),
        )
        .unwrap();
    let revised = app.get(&session).await;
    assert_eq!(
        revised["entryIds"],
        json!([entries[0], entries[1], revision])
    );
    let old = app.get(&format!("{session}?leafId={}", entries[3])).await;
    assert_eq!(old["entryIds"], json!(entries));
    app.request(
        "POST",
        &cmd_path,
        json!({"type":"edit_message","entryId":entries[2]}),
        400,
    )
    .await;
    let first = app
        .command(id, json!({"type":"edit_message","entryId":entries[0]}))
        .await;
    assert_eq!(first["cancelled"], false);
    assert_eq!(app.get(&session).await["messages"], json!([]));
}

#[tokio::test]
async fn offline_project_can_run_fix_commit_and_reopen_a_saved_script() {
    let mut app = App::new();
    let folder = app
        .request("POST", "cwd/browse", json!({"name":"report"}), 201)
        .await;
    let cwd = &folder["path"];
    app.request("POST", "projects", json!({"cwd":cwd}), 200).await;
    let session = app
        .request(
            "POST",
            "agent/new",
            json!({"type":"ensure_session","cwd":cwd}),
            200,
        )
        .await;
    let id = session["sessionId"].as_str().unwrap();
    let bash = |command: &str| json!({"type":"bash", "command":command});
    let setup = app
        .command(id, bash(r#"git init && printf 'done\nopen\ndone\n' > tasks.txt && echo 'sort "$1" | uniq' > report.sh && echo 'sh report.sh tasks.txt | grep "2 done"' > check.sh"#))
        .await;
    assert_eq!(setup["exitCode"], 0, "{setup}");
    let check = bash("sh check.sh");
    let failed = app.command(id, check.clone()).await;
    assert_eq!(failed["exitCode"], 1, "{failed}");

    let edit = super::tools::execute_tool(
        &app.core.storage,
        &app.core.agent.get_live(id).unwrap().cwd,
        &app.core.http_client,
        "edit",
        &json!({"path":"report.sh","oldText":"uniq","newText":"uniq -c"}),
    )
    .await;
    assert!(!edit.is_error, "{}", edit.text);
    let verified = app.command(id, check.clone()).await;
    assert_eq!(verified["exitCode"], 0, "{verified}");
    assert_eq!(verified["output"].as_str().unwrap().trim(), "2 done");
    let saved = app
        .command(id, bash("git add . && git commit -m report && git status"))
        .await;
    assert_eq!(saved["exitCode"], 0, "{saved}");
    assert!(saved["output"].as_str().unwrap().contains("working tree clean"));

    app.reopen();
    assert_eq!(app.command(id, check).await["output"], verified["output"]);
    let history = app.command(id, bash("git log -n 1")).await;
    assert!(history["output"].as_str().unwrap().contains("report"));
}

#[tokio::test]
async fn shell_commands_stay_in_the_session_workspace_and_can_be_cancelled() {
    let mut app = App::new();
    let created = app
        .request("POST", "agent/new", json!({"type":"ensure_session"}), 200)
        .await;
    let id = created["sessionId"].as_str().unwrap();
    let run = app
        .command(
            id,
            json!({"type":"bash","command":"echo hello > greeting && cat greeting"}),
        )
        .await;
    assert_eq!(run["output"], "hello\n");
    assert_eq!(run["exitCode"], 0);
    let escaped = app
        .command(
            id,
            json!({"type":"bash","command":"echo denied > ../outside","excludeFromContext":true}),
        )
        .await;
    assert_ne!(escaped["exitCode"], 0);
    assert!(!app
        .core
        .storage
        .default_cwd
        .parent()
        .unwrap()
        .join("outside")
        .exists());

    let (tx, rx) = tokio::sync::oneshot::channel();
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    let server = tokio::spawn(async move {
        let _connection = listener.accept().await.unwrap();
        tx.send(()).unwrap();
        std::future::pending::<()>().await
    });
    let manager = app.core.agent.clone();
    let sid = id.to_string();
    let task = tokio::spawn(async move {
        manager
            .handle_command(
                &sid,
                &json!({"type":"bash","command":format!("curl http://{address}/")}),
            )
            .await
    });
    timeout(Duration::from_secs(2), rx).await.unwrap().unwrap();
    assert_eq!(
        app.get(&format!("agent/{id}")).await["state"]["isBashRunning"],
        true
    );
    app.request(
        "POST",
        &format!("agent/{id}"),
        json!({"type":"bash","command":"echo duplicate"}),
        400,
    )
    .await;
    assert_eq!(
        app.command(id, json!({"type":"abort_bash"})).await["aborted"],
        true
    );
    let cancelled = timeout(Duration::from_secs(2), task)
        .await
        .unwrap()
        .unwrap()
        .unwrap();
    assert_eq!(cancelled["data"]["cancelled"], true);
    server.abort();
    app.reopen();
    let context = app.get(&format!("sessions/{id}/context")).await;
    assert_eq!(context["messages"][0]["role"], "bashExecution");
    assert_eq!(context["messages"][1]["excludeFromContext"], true);
    assert_eq!(context["messages"][2]["cancelled"], true);
}

#[tokio::test]
async fn provider_validation_matches_the_device_protocols_and_respects_model_overrides() {
    let app = App::new();
    let provider =
        json!({"auth":"none","baseUrl":"http://localhost:11434/v1","api":"openai-completions"});
    for (model, expected) in [
        (json!({"id":"inherit"}), true),
        (json!({"id":"override","api":"openai-responses"}), true),
        (json!({"id":"unknown","api":"unavailable-api"}), false),
        (json!({"id":"invalid","baseUrl":"not a URL"}), false),
        (json!({"id":"file","baseUrl":"file:///tmp/model"}), false),
    ] {
        let check = app
            .request(
                "POST",
                "models-config/test",
                json!({"providerName":"local","provider":provider,"model":model}),
                200,
            )
            .await;
        assert_eq!(check["ok"], expected, "{}", model["id"]);
        let mut config = provider.clone();
        config["models"] = json!([model]);
        app.request(
            "PUT",
            "models-config",
            json!({"providers":{"local":config}}),
            if expected { 200 } else { 400 },
        )
        .await;
    }
    let saved = app.get("models-config").await;
    assert_eq!(saved["providers"]["local"]["models"][0]["id"], "override");
}

#[tokio::test]
async fn catalog_matches_picker_shape_and_new_presets_keep_the_runner_input_modes() {
    let app = App::new();
    let found = app
        .get("models-config/catalog?q=gpt&provider=my-proxy&limit=1")
        .await;
    let items = found["models"].as_array().unwrap();
    assert_eq!(items.len(), 1);
    assert!(items[0]["key"].is_string());
    assert!(items[0]["providerId"].is_string());
    assert!(items[0]["providerName"].is_string());
    assert!(items[0]["providerBaseUrl"].is_string());
    assert!(items[0]["cost"].is_object());
    assert_eq!(items[0]["input"], json!(["text", "image"]));
    let preferred = app
        .get("models-config/catalog?q=gpt&provider=openrouter&limit=1")
        .await;
    assert_eq!(preferred["models"][0]["providerId"], "openrouter");
    let flash = app.get("models-config/catalog?q=deepseek-flash&provider=deepseek").await;
    assert_eq!(flash["models"][0]["id"], "deepseek-flash");
    let key = Uuid::new_v4().to_string();
    app.request("POST", "auth/api-key/openai", json!({"apiKey":key}), 200)
        .await;
    let config = app.get("models-config").await;
    assert!(!config.to_string().contains(&key));
    assert_eq!(config["providers"]["openai"]["api"], "openai-responses");
    let models = app.get("models").await;
    assert_eq!(models["modelList"][0]["supportsVision"], true);
    assert_eq!(models["defaultModel"]["provider"], "openai");
    assert!(models["modelList"]
        .as_array()
        .unwrap()
        .iter()
        .any(|m| m["id"] == "gpt-4.1" && m["contextWindow"] == 1_047_576));
}

#[tokio::test]
async fn device_discovers_models_with_the_draft_protocol_and_the_matching_provider_key() {
    let app = App::new();
    let (tx, mut calls) = mpsc::unbounded_channel();
    let provider = Router::new()
        .route("/v1/models", get(move |h: HeaderMap| {
            let tx = tx.clone();
            async move {
                tx.send((
                    h.get("authorization").is_some_and(|v| v == "Bearer test-only"),
                    h.get("x-api-key").is_some_and(|v| v == "test-only") && h.contains_key("anthropic-version"),
                )).unwrap();
                Json(json!({"data":[
                    {"id":" demo ","display_name":"Demo","context_length":32768,"max_output_tokens":900},
                    {"id":"demo"},{"name":"second","context_window":-5},{"id":" "},null
                ]}))
            }
        }))
        .route("/v1beta/models", get(|h: HeaderMap| async move {
            assert!(h.get("x-goog-api-key").is_some_and(|v| v == "test-only"));
            Json(json!({"models":[
                {"name":"models/flash","displayName":"Flash","inputTokenLimit":8000,"outputTokenLimit":1024,
                 "supportedGenerationMethods":["generateContent"]},
                {"name":"models/embed","supportedGenerationMethods":["embedContent"]}
            ]}))
        }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let root = format!("http://{}", listener.local_addr().unwrap());
    let base = format!("{root}/v1");
    let server = tokio::spawn(async move { axum::serve(listener, provider).await.unwrap() });
    let path = "models-config/discover";
    let draft = json!({"baseUrl":base,"api":"openai-completions","auth":"none","apiKey":"ignored"});
    let listing = app.request("POST", path, draft, 200).await;
    assert_eq!(
        listing["models"],
        json!([
            {"id":"demo","name":"Demo","contextWindow":32768,"maxTokens":900},{"id":"second"}
        ])
    );
    assert_eq!(calls.recv().await, Some((false, false)));
    assert!(app.get("models-config").await["providers"]
        .as_object()
        .unwrap()
        .is_empty());
    let config = json!({"providers":{"demo":{"baseUrl":base,"api":"openai-responses","apiKey":"test-only","models":[{"id":"demo"}]}}});
    app.request("PUT", "models-config", config, 200).await;
    let saved = app.get("models-config").await;
    let mut body =
        json!({"providerName":"demo","api":"openai-responses","baseUrl":format!("{base}/")});
    app.request("POST", path, body.clone(), 200).await;
    assert_eq!(calls.recv().await, Some((true, false)));
    body["baseUrl"] = json!(format!("{root}/changed"));
    assert_eq!(
        app.request("POST", path, body, 400).await["code"],
        "discovery_key_required"
    );
    for api in ["anthropic-messages", "google-generative-ai"] {
        let result = app
            .request(
                "POST",
                path,
                json!({"baseUrl":root,"api":api,"apiKey":"test-only"}),
                200,
            )
            .await;
        if api == "anthropic-messages" {
            assert_eq!(calls.recv().await, Some((false, true)));
        } else {
            assert_eq!(
                result["models"],
                json!([{"id":"flash","name":"Flash","contextWindow":8000,"maxTokens":1024}])
            );
        }
    }
    assert_eq!(saved, app.get("models-config").await);
    server.abort();
}

#[tokio::test]
async fn discovery_bounds_responses_and_keeps_endpoint_error_bodies_private() {
    let provider = Router::new()
        .route(
            "/private/models",
            get(|| async { (StatusCode::UNAUTHORIZED, "sensitive response") }),
        )
        .route(
            "/oversize/models",
            get(|| async { format!(r#"{{"data":[],"extra":"{}"}}"#, "x".repeat(4 * 1024 * 1024)) }),
        )
        .route(
            "/invalid/models",
            get(|| async { Json(json!({"data":null})) }),
        );
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let root = format!("http://{}", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, provider).await.unwrap() });
    let app = App::new();
    let path = "models-config/discover";
    for (suffix, code) in [
        ("private", "discovery_auth"),
        ("oversize", "discovery_invalid_response"),
        ("invalid", "discovery_invalid_response"),
    ] {
        let response = app
            .request(
                "POST",
                path,
                json!({"baseUrl":format!("{root}/{suffix}")}),
                502,
            )
            .await;
        assert_eq!(response["code"], code);
        assert!(!response.to_string().contains("sensitive response"));
    }
    for body in [
        json!({"baseUrl":"file:///tmp/example"}),
        json!({"baseUrl":root,"api":"unknown"}),
        json!({"baseUrl":root,"apiKey":"bad\nvalue"}),
    ] {
        app.request("POST", path, body, 400).await;
    }
    server.abort();
}

async fn responses_app(
    ids: &[&str],
) -> (
    App,
    mpsc::UnboundedReceiver<Value>,
    tokio::task::JoinHandle<()>,
) {
    let (tx, rx) = mpsc::unbounded_channel();
    let provider = Router::new().route("/v1/responses", post(move |Json(input): Json<Value>| {
        let model = input["model"].as_str().unwrap();
        let has_result = input["input"].as_array().unwrap().iter().any(|v| v["type"]=="function_call_output");
        let call = json!({
            "type":"function_call","call_id":"test-call","name":"write",
            "arguments":json!({"path":format!("{model}.txt"),"content":"Done"}).to_string()
        });
        let body = if model=="interrupted" {
            format!("data: {}\n\n",json!({"type":"response.output_item.done","item":call}))
        } else if model=="invalid" {
            "data: {broken\n\n".into()
        } else if model=="empty" {
            "data: {\"type\":\"response.completed\",\"response\":{\"output\":[]}}\n\n".into()
        } else {
            let out = if has_result {
                json!([{"type":"message","content":[{"type":"output_text","text":"Done writing"}]}])
            } else {
                json!([{"type":"reasoning","id":"rs_test","encrypted_content":"opaque","summary":[]},call])
            };
            let completed = json!({"type":"response.completed","response":{
                "output":out,"usage":{"input_tokens":30,"output_tokens":5,"input_tokens_details":{"cached_tokens":8},"output_tokens_details":{"reasoning_tokens":3}}
            }});
            format!("data: {completed}\n\n")
        };
        tx.send(input).unwrap();
        async move { ([("content-type","text/event-stream")],body) }
    }));
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1", listener.local_addr().unwrap());
    let server = tokio::spawn(async move { axum::serve(listener, provider).await.unwrap() });
    let app = App::new();
    let models: Vec<_> = ids
        .iter()
        .map(|id| json!({"id":id,"input":["text","image"],"reasoning":true}))
        .collect();
    app.request(
        "PUT",
        "models-config",
        json!({"providers":{"demo":{
            "auth":"none","api":"openai-responses","baseUrl":url,"models":models
        }}}),
        200,
    )
    .await;
    (app, rx, server)
}

#[tokio::test]
async fn responses_stream_replays_images_reasoning_and_tools_only_after_completion() {
    let ids = ["ok", "interrupted", "invalid", "empty"];
    let (app, mut rx, server) = responses_app(&ids).await;
    for model in ids {
        let result=app.request("POST","agent/new",json!({
            "type":"prompt","message":"Check image","provider":"demo","modelId":model,"thinkingLevel":"high",
            "images":[{"type":"image","mimeType":"image/png","data":"T2s="}]
        }),200).await;
        let id = result["sessionId"].as_str().unwrap();
        let live = app.core.agent.get_live(id).unwrap();
        timeout(Duration::from_secs(3), async {
            while live.state.lock().unwrap().is_running {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        let req = rx.try_recv().unwrap();
        assert_eq!(req["store"], false);
        assert_eq!(req["reasoning"]["effort"], "high");
        assert_eq!(req["input"][0]["content"][0]["type"], "input_text");
        assert_eq!(
            req["input"][0]["content"][1]["image_url"],
            "data:image/png;base64,T2s="
        );
        let ctx = app.get(&format!("sessions/{id}/context")).await;
        let messages = ctx["messages"].as_array().unwrap();
        let last = messages.last().unwrap();
        let file = live.cwd.join(format!("{model}.txt"));
        if model == "ok" {
            assert_eq!(fs::read_to_string(file).unwrap(), "Done");
            let next = rx.try_recv().unwrap();
            assert_eq!(next["input"][1]["encrypted_content"], "opaque");
            assert_eq!(next["input"][2]["type"], "function_call");
            assert_eq!(next["input"][3]["type"], "function_call_output");
            assert_eq!(next["input"][3]["call_id"], "test-call");
            assert_eq!(last["content"][0]["text"], "Done writing");
            assert_eq!(last["usage"]["input"], 22);
            assert_eq!(last["usage"]["cacheRead"], 8);
            assert_eq!(last["usage"]["reasoning"], 3);
            assert_eq!(last["usage"]["totalTokens"], 35);
        } else {
            assert!(!file.exists());
            assert_eq!(last["stopReason"], "error");
        }
        assert!(rx.try_recv().is_err());
    }
    server.abort();
}

#[tokio::test]
async fn local_notifications_follow_visibility_and_keep_read_marks_on_restart() {
    let mut app = App::new();
    let history = "notifications/history";
    let storage = &app.core.storage;
    let id = storage.create_session(&storage.default_cwd, None, None, None, Some("Work"), None).unwrap();
    let live = app.core.agent.ensure_live(&id).unwrap();
    app.core.agent.notify(&live, "completed", None);
    assert_eq!(app.get(history).await["entries"], json!([]));
    app.request("PUT", "notifications/devices", json!({
        "prefs":{"enabled":true,"types":{"completed":true,"input":false,"error":true}}
    }), 200).await;
    for (seq, visible) in [(2, true), (1, false)] {
        app.request("POST", "notifications/presence", json!({
            "clientId":"local", "seq":seq, "visible":visible, "sessionId":id
        }), 204).await;
    }
    app.core.agent.notify(&live, "completed", None);
    app.core.agent.notify(&live, "input", Some(&json!({"id":"disabled"})));
    app.request("POST", "notifications/presence", json!({
        "clientId":"local", "seq":3, "visible":false, "sessionId":id
    }), 204).await;
    app.core.agent.notify(&live, "error", None);
    app.core.agent.notify(&live, "error", None);
    let entries = app.get(history).await["entries"].take();
    assert_eq!(entries.as_array().unwrap().len(), 2);
    assert_eq!(entries[0]["id"], format!("{id}:error"));
    assert_eq!(entries[0]["read"], false);
    assert_eq!(entries[1]["event"]["sessionName"], "Work");
    assert_eq!(entries[1]["read"], true);
    for body in [json!({"ids":[42]}), json!({"ids": vec!["x";101]}), json!({"ids":["x".repeat(257)]})] {
        assert_eq!(app.request("PATCH", history, body, 400).await["code"], "invalid_history_request");
    }
    app.request("PATCH", history, json!({"ids":[], "pad":"x".repeat(40_000)}), 413).await;
    app.request("DELETE", history, json!({"all":1}), 400).await;
    assert_eq!(app.get(history).await["entries"], entries);
    app.request("PATCH", history, json!({"ids":[entries[0]["id"]]}), 200).await;
    app.reopen();
    assert_eq!(app.get(history).await["entries"][0]["read"], true);
    app.request("DELETE", &format!("{history}?id={id}%3Aerror"), Value::Null, 200).await;
    assert_eq!(app.get(history).await["entries"], json!([entries[1]]));
    app.request("DELETE", "notifications/history?all=1", Value::Null, 200).await;
    assert_eq!(app.get(history).await["entries"], json!([]));
}

#[tokio::test]
async fn local_notifications_keep_the_newest_hundred_and_stop_when_disabled() {
    let app = App::new();
    let storage = &app.core.storage;
    let preferences = |enabled| json!({"prefs":{"enabled":enabled,"types":{"completed":true}}});
    app.request("PUT", "notifications/devices", preferences(true), 200).await;
    for index in 0..=100 {
        let id = storage.create_session(&storage.default_cwd, None, None, None, Some(&index.to_string()), None).unwrap();
        let live = app.core.agent.ensure_live(&id).unwrap();
        app.core.agent.notify(&live, "completed", None);
    }
    let history = app.get("notifications/history").await["entries"].take();
    assert_eq!(history.as_array().unwrap().len(), 100);
    assert_eq!(history[0]["event"]["sessionName"], "100");
    assert_eq!(history[99]["event"]["sessionName"], "1");

    app.request("PUT", "notifications/devices", preferences(false), 200).await;
    let last = history[99]["event"]["sessionId"].as_str().unwrap();
    let live = app.core.agent.ensure_live(last).unwrap();
    app.core.agent.notify(&live, "completed", None);
    assert_eq!(app.get("notifications/history").await["entries"], history);
}

#[tokio::test]
async fn a_tool_can_run_only_after_its_own_approval_and_cancellation_revokes_it() {
    let ids = ["once", "deny", "cancel"];
    let (app, _rx, server) = responses_app(&ids).await;
    app.request("PUT", "notifications/devices", json!({
        "prefs":{"enabled":true,"types":{"input":true,"completed":true}}
    }), 200).await;
    app.request(
        "PUT",
        "omp-settings",
        json!({"settings":{"tools":{"approvalMode":"always-ask"}}}),
        200,
    )
    .await;
    for decision in ids {
        let result = app
            .request(
                "POST",
                "agent/new",
                json!({
                    "type":"prompt","message":"Write file","provider":"demo","modelId":decision,
                }),
                200,
            )
            .await;
        let id = result["sessionId"].as_str().unwrap();
        let live = app.core.agent.get_live(id).unwrap();
        let file = live.cwd.join(format!("{decision}.txt"));
        let prompt = timeout(Duration::from_secs(3), async {
            loop {
                if let Some(prompt) = live.state.lock().unwrap().pending_approval().cloned() {
                    break prompt;
                }
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert_eq!(prompt["method"], "approve");
        let alert = app.get("notifications/history").await["entries"][0].take();
        assert_eq!(alert["event"]["requestId"], prompt["id"]);
        assert_eq!(alert["read"], false);
        assert!(!alert.to_string().contains(".txt"));
        assert!(prompt["args"][0]["full"]
            .as_str()
            .unwrap()
            .contains(&format!("{decision}.txt")));
        let answer = json!({"type":"ui_response","id":prompt["id"],"value":"once"});
        let path = format!("agent/{id}");
        app.request(
            "POST",
            &path,
            json!({"type":"ui_response","id":"wrong","value":"once"}),
            400,
        )
        .await;
        assert!(!file.exists());
        if decision == "cancel" {
            app.command(id, json!({"type":"abort"})).await;
            app.request("POST", &path, answer.clone(), 400).await;
        } else {
            app.command(
                id,
                json!({"type":"ui_response","id":prompt["id"],"value":decision}),
            )
            .await;
        }
        timeout(Duration::from_secs(3), async {
            while live.state.lock().unwrap().is_running {
                tokio::task::yield_now().await;
            }
        })
        .await
        .unwrap();
        assert!(live.state.lock().unwrap().pending_approval().is_none());
        let history = app.get("notifications/history").await["entries"].take();
        let current: Vec<_> = history.as_array().unwrap().iter()
            .filter(|entry| entry["event"]["sessionId"] == id).collect();
        assert!(current.iter().any(|entry| entry["id"] == alert["id"] && entry["read"] == true));
        assert_eq!(current.len(), if decision == "cancel" { 1 } else { 2 });
        app.request("POST", &path, answer, 400).await;
        assert_eq!(file.exists(), decision == "once");
    }
    server.abort();
}

#[test]
fn resumed_history_omits_only_unanswered_tool_calls_from_each_turn() {
    let messages = json!([
        {"role":"user","content":"First"},
        {"role":"assistant","content":[{"type":"thinking"},{"type":"toolCall","toolCallId":"again"}]},
        {"role":"user","content":"Next"},
        {"role":"assistant","content":[
            {"type":"text","text":"Checking"},
            {"type":"toolCall","toolCallId":"again"},
            {"type":"toolCall","toolCallId":"cancelled"}
        ]},
        {"role":"toolResult","toolCallId":"again"},
        {"role":"user","content":"Continue"}
    ]);
    let history = super::agent::model_history(messages.as_array().unwrap().clone());
    assert_eq!(history.len(), 5);
    assert_eq!(history[1]["content"], "Next");
    assert_eq!(history[2]["content"].as_array().unwrap().len(), 2);
    assert_eq!(history[2]["content"][1]["toolCallId"], "again");
    assert_eq!(history[3]["role"], "toolResult");
}

#[test]
fn tool_modes_honor_the_shell_override_and_keep_read_access() {
    use super::tools::{
        permission,
        Permission::{Allow, Ask, Deny},
    };
    let write = json!({"tools":{"approvalMode":"write"}});
    assert_eq!(permission(&write, "write", &Value::Null), Allow);
    assert_eq!(permission(&write, "bash", &Value::Null), Ask);
    assert_eq!(permission(&write, "fetch", &Value::Null), Ask);
    let restricted = json!({"tools":{"approvalMode":"always-ask","approval":{"bash":"deny"}}});
    assert_eq!(permission(&restricted, "read", &Value::Null), Allow);
    assert_eq!(permission(&restricted, "edit", &Value::Null), Ask);
    assert_eq!(permission(&restricted, "bash", &Value::Null), Deny);
    assert_eq!(
        permission(&restricted, "git", &json!({"args":["diff"]})),
        Allow
    );
    assert_eq!(
        permission(&restricted, "git", &json!({"args":["checkout"]})),
        Ask
    );
}

#[tokio::test]
async fn message_search_is_local_literal_and_pages_the_original_files() {
    let mut app = App::new();
    let s = &app.core.storage;
    let id = s
        .create_session(&s.default_cwd, None, None, None, Some("Map"), None)
        .unwrap();
    let add = |entry| s.append_entry(&id, entry).unwrap();
    let first =
        add(json!({"type":"message","message":{"role":"user","content":"Older A+B result"}}));
    add(json!({"type":"message","message":{"role":"toolResult","content":"private A+B result"}}));
    add(
        json!({"type":"message","message":{"role":"assistant","content":[{"type":"thinking","thinking":"A+B"}]}}),
    );
    add(json!({"type":"message","message":{"role":"user","content":"AAB regex"}}));
    let second = add(
        json!({"type":"message","message":{"role":"assistant","content":[
        {"type":"thinking","thinking":"hidden"},{"type":"text","text":"👋  你好\na+b result"}]}}),
    );
    let base = "sessions/messages/search?q=A%2BB";
    let page = app.get(&format!("{base}&limit=1")).await;
    assert_eq!(page["scope"], "local");
    assert_eq!(page["partial"], true);
    let hit = &page["results"][0];
    assert_eq!(hit["sessionId"], id);
    assert_eq!(hit["title"], "Map");
    assert_eq!(hit["entryId"], second);
    assert_eq!(hit["role"], "assistant");
    assert_eq!(hit["snippet"], "…👋 你好 a+b result…");
    assert_eq!(hit["matchStart"], 7);
    assert_eq!(hit["matchEnd"], 10);
    let cursor = page["cursor"].as_str().unwrap();
    let more = format!("{base}&cursor={cursor}");
    add(json!({"type":"message","message":{"role":"user","content":"A+B appended"}}));
    let page2 = app.get(&more).await;
    assert_eq!(page2["results"].as_array().unwrap().len(), 1);
    assert_eq!(page2["results"][0]["entryId"], first);
    assert_eq!(page2["partial"], false);
    assert!(page2["cursor"].is_null());
    assert_eq!(app.get(base).await["results"].as_array().unwrap().len(), 3);
    assert_eq!(
        app.get("app-info").await["capabilities"]["messageSearch"],
        true
    );
    for (path, code) in [
        ("q=%20", "query_required"),
        ("q=x&limit=1e1", "invalid_limit"),
        ("q=x&limit=%2B1", "invalid_limit"),
        ("q=x&limit=0001", "invalid_limit"),
        ("q=x&limit=101", "invalid_limit"),
        ("q=x&cursor=bad", "invalid_cursor"),
        (&format!("q=y&cursor={cursor}"), "cursor_query_mismatch"),
        (&format!("q={}", "x".repeat(201)), "query_too_long"),
    ] {
        assert_eq!(
            app.request(
                "GET",
                &format!("sessions/messages/search?{path}"),
                Value::Null,
                400
            )
            .await["code"],
            code
        );
    }
    app.reopen();
    assert_eq!(
        app.request("GET", &more, Value::Null, 409).await["code"],
        "cursor_expired"
    );
}

#[tokio::test]
async fn message_search_skips_oversize_lines_and_preserves_chunk_boundaries() {
    let app = App::new();
    let s = &app.core.storage;
    let id = s
        .create_session(&s.default_cwd, None, None, None, None, None)
        .unwrap();
    let add = |text| {
        s.append_entry(
            &id,
            json!({"type":"message","message":{"role":"user","content":text}}),
        )
        .unwrap()
    };
    let a = add("before needle".to_owned());
    add(format!("needle {}", "x".repeat(1024 * 1024)));
    let b = add(format!(
        "{} needle {}",
        "x".repeat(278000),
        "界".repeat(90000)
    ));
    let results = app.get("sessions/messages/search?q=needle").await;
    assert_eq!(results["results"].as_array().unwrap().len(), 2);
    assert_eq!(results["results"][0]["entryId"], b);
    assert_eq!(results["results"][1]["entryId"], a);
}

#[tokio::test]
async fn message_search_rejects_excess_work_until_a_slot_is_available() {
    let app = App::new();
    let path = "sessions/messages/search?q=test";
    let slots = app.core.message_search.slots.try_acquire_many(2).unwrap();
    assert_eq!(
        app.request("GET", path, Value::Null, 429).await["code"],
        "search_busy"
    );
    drop(slots);
    assert_eq!(app.get(path).await["results"], json!([]));
}

#[tokio::test]
async fn message_search_limits_context_and_continues_after_the_file_budget() {
    let app = App::new();
    let s = &app.core.storage;
    let id = s
        .create_session(&s.default_cwd, None, None, None, None, None)
        .unwrap();
    let context = "👋".repeat(100);
    s.append_entry(&id, json!({"type":"message","message":{"role":"user","content":format!("{context}needle{context}")}})).unwrap();
    let transcript = s.session_files().next().unwrap();
    let file = fs::OpenOptions::new()
        .write(true)
        .open(&transcript)
        .unwrap();
    // A sparse, unfinished line spans the per-file read limit.
    file.set_len(17 * 1024 * 1024).unwrap();
    let path = "sessions/messages/search?q=needle";
    let first = app.get(path).await;
    assert_eq!(first["partial"], true);
    assert_eq!(first["scannedBytes"], 16 * 1024 * 1024);
    assert_eq!(first["results"], json!([]));
    let next = app
        .get(&format!(
            "{path}&cursor={}",
            first["cursor"].as_str().unwrap()
        ))
        .await;
    assert_eq!(next["partial"], false);
    let hit = &next["results"][0];
    assert_eq!(hit["matchStart"], 81);
    assert_eq!(hit["matchEnd"], 87);
    assert_eq!(hit["snippet"].as_str().unwrap().encode_utf16().count(), 168);
    file.set_len(64 * 1024 * 1024 + 1).unwrap();
    let skipped = app.get(path).await;
    assert_eq!(skipped["skippedFiles"], 1);
    assert_eq!(skipped["scannedBytes"], 0);
    assert_eq!(skipped["partial"], false);
}
