//! The Galactic Conquest master server: reads its config, serves campaigns, and prints one ready line.
//!
//! Usage matches the Node server: `gc-master --config <file|-> [--port N] [--mode local|dedicated]
//! [--public-address A] [--bootstrap-token-file F] [--check-config]`, or the config in `GC_CONFIG_JSON`.
//! With `--config -` the config is the first JSON value on stdin, and closing stdin afterwards asks
//! for a graceful shutdown. Logs go to stderr; stdout carries only the ready line.

use std::io::{IsTerminal as _, Read as _, Write as _};
use std::process::ExitCode;
use std::time::Duration;

use gc_server::config::{self, Source};
use gc_server::server;
use tokio::sync::watch;
use tracing_subscriber::EnvFilter;

/// How long shutdown waits for campaigns to save and battles to clean up before exiting anyway: a
/// little under the desktop shell's 5 s stop grace, so the server exits on its own before it is killed.
const SHUTDOWN_GRACE: Duration = Duration::from_secs(4);

/// Runs the server and maps failure to exit code 1.
fn main() -> ExitCode {
    let filter = EnvFilter::try_from_env("GC_LOG").unwrap_or_else(|_| EnvFilter::new("info"));
    let colored = std::io::stderr().is_terminal();
    tracing_subscriber::fmt().with_env_filter(filter).with_ansi(colored).with_writer(std::io::stderr).init();
    let args: Vec<String> = std::env::args().skip(1).collect();
    let env = config::Env::from_process();
    match run(&args, &env) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            tracing::error!(error = %format_args!("{err:#}"), "master.failed");
            ExitCode::FAILURE
        }
    }
}

/// Loads the config, then validates it or serves until stopped.
fn run(args: &[String], env: &config::Env) -> anyhow::Result<()> {
    let cli = config::parse_cli(args)?;
    let document = config::read_document(cli.source.as_ref(), env)?;
    let config = config::load(&cli, &document, env)?;
    let content_dir = config::content_dir(env);
    if cli.check_only {
        return server::check(&config, &content_dir, env);
    }
    let watch_stdin = cli.source == Some(Source::Stdin);
    let runtime = tokio::runtime::Builder::new_multi_thread().enable_all().build()?;
    runtime.block_on(async {
        let running = server::start(config, &content_dir, env).await?;
        print_ready(&running.ready)?;
        stop_on_ctrl_c(running.shutdown.clone());
        if watch_stdin {
            stop_when_stdin_closes(running.shutdown.clone());
        }
        let mut stopping = running.shutdown.subscribe();
        tokio::select! {
            _ = running.done => {}
            () = async {
                let _ = stopping.wait_for(|stop| *stop).await;
                tokio::time::sleep(SHUTDOWN_GRACE).await;
            } => tracing::warn!("master.shutdown.timed_out"),
        }
        Ok(())
    })
}

/// Prints the ready line and flushes it.
fn print_ready(ready: &server::Ready) -> anyhow::Result<()> {
    let mut stdout = std::io::stdout().lock();
    writeln!(stdout, "{}", serde_json::to_string(ready)?)?;
    stdout.flush()?;
    Ok(())
}

/// Stops the server on Ctrl+C, and on SIGTERM on unix (systemd and Docker stops).
fn stop_on_ctrl_c(shutdown: watch::Sender<bool>) {
    tokio::spawn(async move {
        let reason = wait_for_stop_signal().await;
        tracing::info!(signal = reason, "master.shutdown.signal");
        shutdown.send_replace(true);
    });
}

/// Resolves with the name of the first stop signal received.
#[cfg(unix)]
async fn wait_for_stop_signal() -> &'static str {
    use tokio::signal::unix::{signal, SignalKind};
    match signal(SignalKind::terminate()) {
        Ok(mut term) => tokio::select! {
            _ = tokio::signal::ctrl_c() => "SIGINT",
            _ = term.recv() => "SIGTERM",
        },
        Err(_) => {
            let _ = tokio::signal::ctrl_c().await;
            "SIGINT"
        }
    }
}

/// Resolves with the name of the first stop signal received.
#[cfg(not(unix))]
async fn wait_for_stop_signal() -> &'static str {
    let _ = tokio::signal::ctrl_c().await;
    "ctrl_c"
}

/// Stops the server once stdin reaches its end: the desktop shell's request for a graceful shutdown.
/// A plain thread reads it, so a stdin that never closes cannot hold up the runtime's exit.
fn stop_when_stdin_closes(shutdown: watch::Sender<bool>) {
    let spawned = std::thread::Builder::new().name("gc-stdin-watch".to_owned()).spawn(move || {
        let mut buffer = [0u8; 256];
        let mut stdin = std::io::stdin().lock();
        while matches!(stdin.read(&mut buffer), Ok(read) if read > 0) {}
        tracing::info!("master.shutdown.stdin_closed");
        shutdown.send_replace(true);
    });
    if let Err(err) = spawned {
        tracing::warn!(error = %err, "master.stdin_watch.failed");
    }
}
