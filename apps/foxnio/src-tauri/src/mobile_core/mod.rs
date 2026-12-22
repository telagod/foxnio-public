pub mod agent;
pub mod events;
pub mod git;
pub mod llm;
mod message_search;
mod notifications;
mod queue;
pub mod routes;
mod search;
pub mod shell;
pub mod storage;
pub mod tools;

use crate::mobile_core::agent::AgentManager;
use crate::mobile_core::events::EventHub;
use crate::mobile_core::storage::EmbeddedStorage;
use axum::Router;
use std::path::PathBuf;
use std::sync::Arc;

pub struct EmbeddedOmpCore {
    pub storage: Arc<EmbeddedStorage>,
    pub events: Arc<EventHub>,
    pub agent: Arc<AgentManager>,
    pub http_client: reqwest::Client,
    message_search: message_search::Search,
}

impl EmbeddedOmpCore {
    pub fn new(data_dir: PathBuf, http_client: reqwest::Client) -> Result<Arc<Self>, String> {
        let storage = Arc::new(EmbeddedStorage::new(data_dir)?);
        let events = Arc::new(EventHub::new());
        let agent = Arc::new(AgentManager::new(
            storage.clone(),
            events.clone(),
            http_client.clone(),
        ));
        Ok(Arc::new(Self {
            storage,
            events,
            agent,
            http_client,
            message_search: message_search::Search::new(),
        }))
    }

    pub fn router(self: &Arc<Self>) -> Router {
        routes::build_embedded_router(self.clone())
    }

    pub fn default_cwd_string(&self) -> String {
        self.storage.default_cwd.to_string_lossy().to_string()
    }
}

#[cfg(test)]
mod tests;
