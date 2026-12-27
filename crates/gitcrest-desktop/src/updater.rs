//! Cross-platform updater & Ed25519 Linux release manifest verifier.
//! Re-exports the canonical implementation from `gitcrest-nshm` so both the
//! GPUI desktop host and the NSH TSX Settings panel share one trust policy.

#[allow(unused_imports)]
pub use gitcrest_nshm::updater::{
    CURRENT_VERSION, UpdateStatusDto, canonicalize_linux_update_manifest, check_for_updates,
    current_platform_name, get_cached_update_status, is_newer_version,
    read_embedded_linux_public_key, verify_linux_update_manifest_signature,
};
