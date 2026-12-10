// SPDX-License-Identifier: UNLICENSED
pragma solidity 0.8.35;

import {AccessControl} from "@openzeppelin/contracts/access/AccessControl.sol";

/// @notice Registers version hashes and links them to their immediate predecessors.
contract CareProofAnchor is AccessControl {
    bytes32 public constant WRITER_ROLE = keccak256("WRITER_ROLE");

    struct Entry {
        bytes32 previousVersionHash;
        bool exists;
        bool hasSuccessor;
    }

    mapping(bytes32 versionHash => Entry entry) private anchors;

    error ZeroRoleAccount(bytes32 role);
    error ZeroVersionHash();
    error VersionAlreadyAnchored(bytes32 versionHash);
    error PreviousVersionNotAnchored(bytes32 previousVersionHash);
    error PreviousVersionHasSuccessor(bytes32 previousVersionHash);

    event Anchored(bytes32 indexed versionHash, bytes32 previousVersionHash);

    constructor(address initialAdmin, address initialWriter) {
        if (initialAdmin == address(0)) revert ZeroRoleAccount(DEFAULT_ADMIN_ROLE);
        if (initialWriter == address(0)) revert ZeroRoleAccount(WRITER_ROLE);
        _grantRole(DEFAULT_ADMIN_ROLE, initialAdmin);
        _grantRole(WRITER_ROLE, initialWriter);
    }

    /// @param previousVersionHash Zero for a root, otherwise an existing version with no successor.
    function anchor(bytes32 versionHash, bytes32 previousVersionHash) external onlyRole(WRITER_ROLE) {
        if (versionHash == bytes32(0)) revert ZeroVersionHash();
        if (anchors[versionHash].exists) revert VersionAlreadyAnchored(versionHash);

        if (previousVersionHash != bytes32(0)) {
            Entry storage previous = anchors[previousVersionHash];
            if (!previous.exists) revert PreviousVersionNotAnchored(previousVersionHash);
            if (previous.hasSuccessor) revert PreviousVersionHasSuccessor(previousVersionHash);
            previous.hasSuccessor = true;
        }

        anchors[versionHash] = Entry({
            previousVersionHash: previousVersionHash,
            exists: true,
            hasSuccessor: false
        });
        emit Anchored(versionHash, previousVersionHash);
    }

    function getAnchor(bytes32 versionHash) external view returns (bool exists, bytes32 previousVersionHash) {
        Entry storage entry = anchors[versionHash];
        return (entry.exists, entry.previousVersionHash);
    }
}
