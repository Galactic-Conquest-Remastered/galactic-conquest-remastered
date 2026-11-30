//! The EOS product credentials the build compiled in from `.env`; absent means EOS is off.

// `build.rs` writes these constants to a file in OUT_DIR, so the secret never appears in the build output.
mod settings {
    include!(concat!(env!("OUT_DIR"), "/eos_settings.rs"));
}

/// Developer-portal ids and the player client's credentials.
#[derive(Clone, Copy)]
pub struct Credentials {
    pub product_id: &'static str,
    pub sandbox_id: &'static str,
    pub deployment_id: &'static str,
    pub client_id: &'static str,
    pub client_secret: &'static str,
}

impl std::fmt::Debug for Credentials {
    /// Never prints the client secret.
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("Credentials")
            .field("product_id", &self.product_id)
            .field("sandbox_id", &self.sandbox_id)
            .field("deployment_id", &self.deployment_id)
            .field("client_id", &self.client_id)
            .field("client_secret", &"<redacted>")
            .finish()
    }
}

/// The compiled-in credentials, or `None` when the build had any of them missing.
pub fn embedded() -> Option<Credentials> {
    let present = |value: Option<&'static str>| value.filter(|text| !text.trim().is_empty());
    Some(Credentials {
        product_id: present(settings::PRODUCT_ID)?,
        sandbox_id: present(settings::SANDBOX_ID)?,
        deployment_id: present(settings::DEPLOYMENT_ID)?,
        client_id: present(settings::CLIENT_ID)?,
        client_secret: present(settings::CLIENT_SECRET)?,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn debug_output_hides_the_secret() {
        let credentials = Credentials {
            product_id: "p",
            sandbox_id: "s",
            deployment_id: "d",
            client_id: "c",
            client_secret: "hunter2",
        };
        assert!(!format!("{credentials:?}").contains("hunter2"));
    }
}
