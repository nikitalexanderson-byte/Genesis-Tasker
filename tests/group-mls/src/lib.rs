//! Isolated qualification of library membership semantics. This is not the GENESIS transport.

#[cfg(test)]
mod tests {
    use openmls::prelude::*;
    use openmls_basic_credential::SignatureKeyPair;
    use openmls_rust_crypto::OpenMlsRustCrypto;
    use openmls_traits::OpenMlsProvider;
    use tls_codec::{Deserialize, Serialize};

    const SUITE: Ciphersuite = Ciphersuite::MLS_128_DHKEMX25519_AES128GCM_SHA256_Ed25519;

    struct Client {
        provider: OpenMlsRustCrypto,
        signer: SignatureKeyPair,
        credential: CredentialWithKey,
    }

    impl Client {
        fn new(id: &[u8]) -> Self {
            let provider = OpenMlsRustCrypto::default();
            let signer = SignatureKeyPair::new(SUITE.signature_algorithm()).unwrap();
            signer.store(provider.storage()).unwrap();
            let credential = CredentialWithKey {
                credential: BasicCredential::new(id.to_vec()).into(),
                signature_key: signer.to_public_vec().into(),
            };
            Self { provider, signer, credential }
        }

        fn package(&self) -> KeyPackage {
            KeyPackage::builder()
                .build(SUITE, &self.provider, &self.signer, self.credential.clone())
                .unwrap()
                .key_package()
                .clone()
        }

        fn join(&self, welcome: &MlsMessageOut) -> MlsGroup {
            let bytes = welcome.tls_serialize_detached().unwrap();
            let message = MlsMessageIn::tls_deserialize_exact(&bytes).unwrap();
            let MlsMessageBodyIn::Welcome(welcome) = message.extract() else {
                panic!("expected a welcome packet");
            };
            let config = MlsGroupJoinConfig::builder()
                .use_ratchet_tree_extension(true)
                .build();
            StagedWelcome::new_from_welcome(&self.provider, &config, welcome, None)
                .unwrap()
                .into_group(&self.provider)
                .unwrap()
        }

        fn application(&self, group: &mut MlsGroup, body: &[u8]) -> MlsMessageOut {
            group.create_message(&self.provider, &self.signer, body).unwrap()
        }
    }

    fn transport(message: &MlsMessageOut) -> ProtocolMessage {
        let bytes = message.tls_serialize_detached().unwrap();
        MlsMessageIn::tls_deserialize_exact(&bytes).unwrap().try_into_protocol_message().unwrap()
    }

    fn read(client: &Client, group: &mut MlsGroup, wire: &MlsMessageOut) -> Option<Vec<u8>> {
        let received = group.process_message(&client.provider, transport(wire)).ok()?;
        match received.into_content() {
            ProcessedMessageContent::ApplicationMessage(message) => Some(message.into_bytes()),
            _ => None,
        }
    }

    fn accept_commit(client: &Client, group: &mut MlsGroup, wire: &MlsMessageOut) {
        let processed = group.process_message(&client.provider, transport(wire)).unwrap();
        let ProcessedMessageContent::StagedCommitMessage(commit) = processed.into_content() else {
            panic!("expected a membership commit");
        };
        group.merge_staged_commit(&client.provider, *commit).unwrap();
    }

    #[test]
    fn welcome_does_not_share_old_history_and_removal_closes_new_epoch() {
        let owner = Client::new(b"owner-device");
        let peer = Client::new(b"peer-device");
        let peer_second = Client::new(b"peer-device-2");
        let remaining = Client::new(b"remaining-device");
        let config = MlsGroupCreateConfig::builder()
            .ciphersuite(SUITE)
            .use_ratchet_tree_extension(true)
            .build();
        let mut owner_group = MlsGroup::new(
            &owner.provider, &owner.signer, &config, owner.credential.clone(),
        ).unwrap();
        let before = owner.application(&mut owner_group, b"before the invitation");
        let (_, welcome, _) = owner_group.add_members(
            &owner.provider, &owner.signer, &[peer.package(), peer_second.package(), remaining.package()],
        ).unwrap();
        owner_group.merge_pending_commit(&owner.provider).unwrap();
        let mut peer_group = peer.join(&welcome);
        let mut peer_second_group = peer_second.join(&welcome);
        let mut remaining_group = remaining.join(&welcome);
        assert!(read(&peer, &mut peer_group, &before).is_none());
        assert!(read(&peer_second, &mut peer_second_group, &before).is_none());

        let inside = owner.application(&mut owner_group, b"while both are members");
        assert_eq!(read(&peer, &mut peer_group, &inside).as_deref(), Some(b"while both are members".as_slice()));
        assert_eq!(read(&peer_second, &mut peer_second_group, &inside).as_deref(), Some(b"while both are members".as_slice()));
        assert!(read(&peer, &mut peer_group, &inside).is_none());

        let (removal, _, _) = owner_group.remove_members(
            &owner.provider, &owner.signer, &[peer_group.own_leaf_index(), peer_second_group.own_leaf_index()],
        ).unwrap();
        owner_group.merge_pending_commit(&owner.provider).unwrap();
        accept_commit(&remaining, &mut remaining_group, &removal);
        let after = owner.application(&mut owner_group, b"after the peer left");
        assert!(read(&peer, &mut peer_group, &after).is_none());
        assert!(read(&peer_second, &mut peer_second_group, &after).is_none());
        assert_eq!(read(&remaining, &mut remaining_group, &after).as_deref(), Some(b"after the peer left".as_slice()));
    }
}
