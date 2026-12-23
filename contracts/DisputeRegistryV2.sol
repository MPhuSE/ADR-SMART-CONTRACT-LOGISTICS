// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

import "@openzeppelin/contracts/access/AccessControl.sol";
import "@openzeppelin/contracts/utils/ReentrancyGuard.sol";

contract DisputeRegistryV2 is AccessControl, ReentrancyGuard {
    bytes32 public constant EXPERT_ROLE = keccak256("EXPERT_ROLE");
    bytes32 public constant RESOLUTION_ROLE = keccak256("RESOLUTION_ROLE"); // Granted to DisputeResolution.sol

    uint256 public constant ARBITRATOR_STAKE = 1 ether;
    uint256 public constant EXPERT_STAKE = 2 ether;

    struct ArbitratorProfile {
        bool isRegistered;
        uint256 stakedAmount;
        uint256 activeDisputes;
        uint256 correctVotes;
        uint256 wrongVotes;
    }

    mapping(address => ArbitratorProfile) public arbitrators;
    address[] public registeredArbitrators;

    mapping(address => ArbitratorProfile) public experts;
    address[] public registeredExperts;

    event ArbitratorRegistered(address indexed arbitrator, uint256 amount);
    event ExpertRegistered(address indexed expert, uint256 amount);
    event Unstaked(address indexed user, uint256 amount);
    event Slashed(address indexed user, uint256 amount);
    event Rewarded(address indexed user, uint256 amount);

    constructor() {
        _grantRole(DEFAULT_ADMIN_ROLE, msg.sender);
    }

    // A single seat type per account prevents debiting the wrong role.
    mapping(address => bool) private listedJury;
    mapping(address => bool) private listedExpert;

    function topUp() external payable {
        bool jury = arbitrators[msg.sender].isRegistered;
        require(jury || experts[msg.sender].isRegistered, "Inactive");
        ArbitratorProfile storage profile = jury ? arbitrators[msg.sender] : experts[msg.sender];
        uint256 target = jury ? ARBITRATOR_STAKE : EXPERT_STAKE;
        require(msg.value > 0 && profile.stakedAmount + msg.value == target, "Restore full stake");
        profile.stakedAmount = target;
    }

    function registerArbitrator() external payable nonReentrant {
        require(!experts[msg.sender].isRegistered, "Conflicting role");
        require(msg.value == ARBITRATOR_STAKE, "Incorrect stake");
        require(!arbitrators[msg.sender].isRegistered, "Already registered");

        arbitrators[msg.sender] = ArbitratorProfile({
            isRegistered: true,
            stakedAmount: msg.value,
            activeDisputes: 0,
            correctVotes: 0,
            wrongVotes: 0
        });
        if (!listedJury[msg.sender]) {
            listedJury[msg.sender] = true;
            registeredArbitrators.push(msg.sender);
        }
        emit ArbitratorRegistered(msg.sender, msg.value);
    }

    function registerExpert() external payable nonReentrant {
        require(!arbitrators[msg.sender].isRegistered, "Conflicting role");
        require(msg.value == EXPERT_STAKE, "Incorrect stake");
        require(!experts[msg.sender].isRegistered, "Already registered");

        experts[msg.sender] = ArbitratorProfile({
            isRegistered: true,
            stakedAmount: msg.value,
            activeDisputes: 0,
            correctVotes: 0,
            wrongVotes: 0
        });
        if (!listedExpert[msg.sender]) {
            listedExpert[msg.sender] = true;
            registeredExperts.push(msg.sender);
        }
        _grantRole(EXPERT_ROLE, msg.sender);
        emit ExpertRegistered(msg.sender, msg.value);
    }

    function unstake() external nonReentrant {
        if (arbitrators[msg.sender].isRegistered) {
            require(arbitrators[msg.sender].activeDisputes == 0, "Active disputes");
            uint256 amount = arbitrators[msg.sender].stakedAmount;
            arbitrators[msg.sender].isRegistered = false;
            arbitrators[msg.sender].stakedAmount = 0;
            (bool sent,) = payable(msg.sender).call{value: amount}("");
            require(sent, "Transfer failed");
            emit Unstaked(msg.sender, amount);
        } else if (experts[msg.sender].isRegistered) {
            require(experts[msg.sender].activeDisputes == 0, "Active disputes");
            uint256 amount = experts[msg.sender].stakedAmount;
            experts[msg.sender].isRegistered = false;
            experts[msg.sender].stakedAmount = 0;
            _revokeRole(EXPERT_ROLE, msg.sender);
            (bool sent,) = payable(msg.sender).call{value: amount}("");
            require(sent, "Transfer failed");
            emit Unstaked(msg.sender, amount);
        } else {
            revert("Not registered");
        }
    }

    function lockArbitrator(address _arbitrator) external onlyRole(RESOLUTION_ROLE) {
        if (arbitrators[_arbitrator].isRegistered) {
            arbitrators[_arbitrator].activeDisputes++;
        } else if (experts[_arbitrator].isRegistered) {
            experts[_arbitrator].activeDisputes++;
        }
    }

    function releaseArbitrator(address _arbitrator) external onlyRole(RESOLUTION_ROLE) {
        if (arbitrators[_arbitrator].isRegistered) {
            if (arbitrators[_arbitrator].activeDisputes > 0) {
                arbitrators[_arbitrator].activeDisputes--;
            }
        } else if (experts[_arbitrator].isRegistered) {
            if (experts[_arbitrator].activeDisputes > 0) {
                experts[_arbitrator].activeDisputes--;
            }
        }
    }

    function slash(address _user, uint256 _amount) external onlyRole(RESOLUTION_ROLE) nonReentrant {
        if (arbitrators[_user].isRegistered) {
            uint256 slashAmount = arbitrators[_user].stakedAmount >= _amount ? _amount : arbitrators[_user].stakedAmount;
            arbitrators[_user].stakedAmount -= slashAmount;
            arbitrators[_user].wrongVotes++;
            emit Slashed(_user, slashAmount);
        } else if (experts[_user].isRegistered) {
            uint256 slashAmount = experts[_user].stakedAmount >= _amount ? _amount : experts[_user].stakedAmount;
            experts[_user].stakedAmount -= slashAmount;
            experts[_user].wrongVotes++;
            emit Slashed(_user, slashAmount);
        }

    }

    function reward(address _user, uint256 _amount) external onlyRole(RESOLUTION_ROLE) {
        if (arbitrators[_user].isRegistered) {
            arbitrators[_user].correctVotes++;
        } else if (experts[_user].isRegistered) {
            experts[_user].correctVotes++;
        }
        if (_amount > 0) {
            emit Rewarded(_user, _amount);
        }
    }

    // Deterministic for paired experiments. Each address appears once per list.
    function selectJury(uint256 seed, uint256 count) external view returns (address[] memory) {
        return _select(registeredArbitrators, arbitrators, ARBITRATOR_STAKE, seed, count);
    }

    function selectExpertPanel(uint256 seed, uint256 count) external view returns (address[] memory) {
        return _select(registeredExperts, experts, EXPERT_STAKE, seed, count);
    }

    function _select(address[] storage pool, mapping(address => ArbitratorProfile) storage profiles,
        uint256 floor, uint256 seed, uint256 count) private view returns (address[] memory seats) {
        require(count <= pool.length, "Insufficient pool");
        seats = new address[](count);
        uint256 found;
        for (uint256 i; i < pool.length && found < count; ++i) {
            address candidate = pool[addmod(seed, i, pool.length)];
            ArbitratorProfile storage member = profiles[candidate];
            if (member.isRegistered && member.stakedAmount >= floor) seats[found++] = candidate;
        }
        require(found == count, "Insufficient eligible members");
    }
}
