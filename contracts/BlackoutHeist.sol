// SPDX-License-Identifier: Apache-2.0
pragma solidity ^0.8.24;

import {FHE, ebool, euint8, euint16, euint128, externalEuint8} from "@fhevm/solidity/lib/FHE.sol";
import {ZamaEthereumConfig} from "@fhevm/solidity/config/ZamaConfig.sol";
import {MuseumData as M} from "./MuseumData.sol";

/// @title Blackout Heist
/// @notice A museum heist in the dark. Four guards stand somewhere in the museum,
///         one per wing. Where they stand is encrypted: nobody can read it, not the
///         thief, not the chain. The thief gets three nights. Each night they walk
///         a public path; the contract works out, on the encrypted posts, the first
///         step at which a flashlight caught them, and only the thief can decrypt
///         that. When the last night is over the posts are opened for everyone,
///         with a KMS proof, and the contract replays every night in the clear.
/// @dev    How a night is checked: for every wing the contract builds a public
///         128-bit table whose byte k is the first step a guard on post k of that
///         wing would see the thief (255 if never). One encrypted shift by
///         post * 8 reads the right byte, and the smallest of the four bytes is
///         the moment the alarm goes off. A night costs about 2.5M HCU whatever
///         the path length.
contract BlackoutHeist is ZamaEthereumConfig {
    uint8 public constant NIGHTS = 3;
    uint8 public constant NEVER = M.NEVER;
    uint256 public constant LEADERBOARD_SIZE = 10;

    enum Mode {
        Solo,
        Duel
    }

    enum Stage {
        None,
        /// A duel waiting for its thief.
        Open,
        Playing,
        /// All nights played; posts and results can be publicly decrypted.
        Ended,
        /// Posts and results decrypted, checked and stored in the clear.
        Revealed
    }

    struct Game {
        address thief;
        address curator;
        Mode mode;
        Stage stage;
        uint8 nightsPlayed;
        uint64 startedAt;
        euint8[4] posts;
        euint8[3] spotted;
        euint16 stolen;
        euint16 loot;
        bytes[3] paths;
    }

    struct Revealed {
        uint8[4] posts;
        uint8[3] spotted;
        uint16 stolen;
        uint16 loot;
    }

    struct Entry {
        uint256 gameId;
        address thief;
        uint16 loot;
    }

    mapping(uint256 gameId => Game) private _games;
    mapping(uint256 gameId => Revealed) private _revealed;
    mapping(address player => uint256[]) private _gamesOf;
    Entry[] private _leaderboard;
    uint256 public gameCount;

    event GameStarted(uint256 indexed gameId, address indexed thief, address indexed curator, Mode mode);
    event DuelOpened(uint256 indexed gameId, address indexed curator, address invited);
    event NightPlayed(uint256 indexed gameId, uint8 night, bytes path);
    event GameEnded(uint256 indexed gameId);
    event GameRevealed(uint256 indexed gameId, uint8[4] posts, uint16 loot);

    error NoSuchGame();
    error WrongStage();
    error NotYourGame();
    error NotInvited();
    error CuratorCannotSteal();
    error BadPath(uint256 step);
    error ReplayMismatch(uint256 night);

    // ---------------------------------------------------------------- start

    /// @notice Start a solo heist against four guards placed by onchain encrypted randomness.
    function startSolo() external returns (uint256 gameId) {
        gameId = _newGame(msg.sender, address(0), Mode.Solo);
        Game storage g = _games[gameId];
        for (uint256 w; w < M.WINGS; ++w) {
            euint8 post = FHE.randEuint8(uint8(M.POSTS_PER_WING));
            FHE.allowThis(post);
            g.posts[w] = post;
        }
        _startPlaying(g);
        emit GameStarted(gameId, msg.sender, address(0), Mode.Solo);
    }

    /// @notice Open a duel: the caller is the curator and places one guard per wing.
    /// @param posts Encrypted post (0..15) for each wing.
    /// @param invited The only address allowed to play the thief, or zero for anyone.
    function openDuel(
        externalEuint8[4] calldata posts,
        bytes calldata inputProof,
        address invited
    ) external returns (uint256 gameId) {
        if (invited == msg.sender) revert CuratorCannotSteal();
        gameId = _newGame(invited, msg.sender, Mode.Duel);
        Game storage g = _games[gameId];
        for (uint256 w; w < M.WINGS; ++w) {
            euint8 post = FHE.and(FHE.fromExternal(posts[w], inputProof), uint8(M.POSTS_PER_WING - 1));
            FHE.allowThis(post);
            FHE.allow(post, msg.sender);
            g.posts[w] = post;
        }
        g.stage = Stage.Open;
        emit DuelOpened(gameId, msg.sender, invited);
    }

    /// @notice Take the thief's role in an open duel.
    function joinDuel(uint256 gameId) external {
        Game storage g = _game(gameId);
        if (g.stage != Stage.Open) revert WrongStage();
        if (msg.sender == g.curator) revert CuratorCannotSteal();
        if (g.thief == address(0)) {
            g.thief = msg.sender;
            _gamesOf[msg.sender].push(gameId);
        } else if (g.thief != msg.sender) {
            revert NotInvited();
        }
        _startPlaying(g);
        emit GameStarted(gameId, msg.sender, g.curator, Mode.Duel);
    }

    // ---------------------------------------------------------------- nights

    /// @notice Play the next night along `path`: one byte per cell, starting at the
    ///         entrance, each step to a neighbouring floor cell. The thief leaves the
    ///         way they came in.
    function sneak(uint256 gameId, bytes calldata path) external {
        Game storage g = _game(gameId);
        if (g.stage != Stage.Playing) revert WrongStage();
        if (msg.sender != g.thief) revert NotYourGame();

        (uint128[4] memory tables, uint16 onPath) = plan(path);
        uint8 night = g.nightsPlayed;

        // The first step at which any guard sees the thief.
        euint8 spotted;
        bool any;
        for (uint256 w; w < M.WINGS; ++w) {
            if (tables[w] == type(uint128).max) continue; // no post of this wing sees the path
            euint8 shift = FHE.shl(g.posts[w], 3);
            euint8 seen = FHE.asEuint8(FHE.shr(FHE.asEuint128(tables[w]), shift));
            spotted = any ? FHE.min(spotted, seen) : seen;
            any = true;
        }
        if (!any) spotted = FHE.asEuint8(NEVER);

        // Paintings on the path count only if the thief got away unseen.
        if (onPath != 0) {
            ebool escaped = FHE.eq(spotted, NEVER);
            euint16 stolen = g.stolen;
            euint16 loot = g.loot;
            for (uint256 i; i < M.PAINTINGS; ++i) {
                uint16 bit = uint16(1 << i);
                if (onPath & bit == 0) continue;
                ebool fresh = FHE.and(escaped, FHE.eq(FHE.and(stolen, bit), 0));
                loot = FHE.select(fresh, FHE.add(loot, _clearValue(i)), loot);
            }
            stolen = FHE.select(escaped, FHE.or(stolen, onPath), stolen);
            g.stolen = _share(g, stolen);
            g.loot = _share(g, loot);
        }

        g.spotted[night] = _share(g, spotted);
        g.paths[night] = path;
        g.nightsPlayed = night + 1;
        emit NightPlayed(gameId, night, path);

        if (night + 1 == NIGHTS) _end(gameId, g);
    }

    // ---------------------------------------------------------------- reveal

    /// @notice Handles to decrypt publicly once the game has ended, in this order:
    ///         the four posts, the three nights, the stolen paintings and the loot.
    function revealHandles(uint256 gameId) public view returns (bytes32[] memory handles) {
        Game storage g = _game(gameId);
        handles = new bytes32[](9);
        for (uint256 w; w < 4; ++w) handles[w] = FHE.toBytes32(g.posts[w]);
        for (uint256 n; n < 3; ++n) handles[4 + n] = FHE.toBytes32(g.spotted[n]);
        handles[7] = FHE.toBytes32(g.stolen);
        handles[8] = FHE.toBytes32(g.loot);
    }

    /// @notice Store the publicly decrypted results. Anyone can call it with the
    ///         relayer's answer; the KMS signatures are checked, and every night is
    ///         replayed in the clear against the opened posts.
    function reveal(uint256 gameId, bytes calldata cleartexts, bytes calldata decryptionProof) external {
        Game storage g = _game(gameId);
        if (g.stage != Stage.Ended) revert WrongStage();
        FHE.checkSignatures(revealHandles(gameId), cleartexts, decryptionProof);

        Revealed storage r = _revealed[gameId];
        (r.posts, r.spotted, r.stolen, r.loot) = abi.decode(cleartexts, (uint8[4], uint8[3], uint16, uint16));

        uint16 stolen;
        uint16 loot;
        for (uint256 n; n < NIGHTS; ++n) {
            (uint128[4] memory tables, uint16 onPath) = plan(g.paths[n]);
            uint8 spotted = NEVER;
            for (uint256 w; w < M.WINGS; ++w) {
                uint8 seen = uint8(tables[w] >> (uint256(r.posts[w]) * 8));
                if (seen < spotted) spotted = seen;
            }
            if (spotted != r.spotted[n]) revert ReplayMismatch(n);
            if (spotted == NEVER) {
                for (uint256 i; i < M.PAINTINGS; ++i) {
                    uint16 bit = uint16(1 << i);
                    if (onPath & bit != 0 && stolen & bit == 0) loot += _clearValue(i);
                }
                stolen |= onPath;
            }
        }
        if (stolen != r.stolen || loot != r.loot) revert ReplayMismatch(NIGHTS);

        g.stage = Stage.Revealed;
        if (g.mode == Mode.Solo) _rank(gameId, g.thief, loot);
        emit GameRevealed(gameId, r.posts, loot);
    }

    // ---------------------------------------------------------------- views

    /// @notice Checks a path and builds the four first-seen tables and the painting mask.
    function plan(bytes memory path) public pure returns (uint128[4] memory tables, uint16 onPath) {
        uint256 n = path.length;
        if (n == 0 || n > M.MAX_STEPS + 1) revert BadPath(0);
        if (uint8(path[0]) != M.ENTRANCE) revert BadPath(0);
        bytes memory watch = M.WATCH;
        bytes memory paintingAt = M.PAINTING_AT;
        for (uint256 w; w < 4; ++w) tables[w] = type(uint128).max;
        uint64 found;
        uint256 prev = M.ENTRANCE;
        for (uint256 step; step < n; ++step) {
            uint256 c = uint8(path[step]);
            if (step > 0) {
                if ((M.WALKABLE >> c) & 1 == 0 || !_adjacent(prev, c)) revert BadPath(step);
            }
            uint64 fresh = _watchOf(watch, c) & ~found;
            found |= fresh;
            while (fresh != 0) {
                uint64 low = fresh & (~fresh + 1);
                fresh ^= low;
                uint256 post = _bitIndex(low);
                uint128 shift = uint128((post & 15) * 8);
                uint256 w = post >> 4;
                tables[w] = (tables[w] & ~(uint128(0xff) << shift)) | (uint128(step) << shift);
            }
            uint8 p = uint8(paintingAt[c]);
            if (p != 0) onPath |= uint16(1 << (p - 1));
            prev = c;
        }
    }

    function gameInfo(
        uint256 gameId
    )
        external
        view
        returns (address thief, address curator, Mode mode, Stage stage, uint8 nightsPlayed, uint64 startedAt)
    {
        Game storage g = _game(gameId);
        return (g.thief, g.curator, g.mode, g.stage, g.nightsPlayed, g.startedAt);
    }

    /// @notice Encrypted results the thief (and, in a duel, the curator) can decrypt.
    function nightHandles(
        uint256 gameId
    ) external view returns (bytes32[3] memory spotted, bytes32 stolen, bytes32 loot) {
        Game storage g = _game(gameId);
        for (uint256 n; n < 3; ++n) spotted[n] = FHE.toBytes32(g.spotted[n]);
        return (spotted, FHE.toBytes32(g.stolen), FHE.toBytes32(g.loot));
    }

    /// @notice Encrypted guard posts; in a duel the curator can decrypt them.
    function postHandles(uint256 gameId) external view returns (bytes32[4] memory posts) {
        Game storage g = _game(gameId);
        for (uint256 w; w < 4; ++w) posts[w] = FHE.toBytes32(g.posts[w]);
    }

    function paths(uint256 gameId) external view returns (bytes[3] memory) {
        return _game(gameId).paths;
    }

    function revealed(uint256 gameId) external view returns (Revealed memory) {
        if (_game(gameId).stage != Stage.Revealed) revert WrongStage();
        return _revealed[gameId];
    }

    function gamesOf(address player) external view returns (uint256[] memory) {
        return _gamesOf[player];
    }

    function leaderboard() external view returns (Entry[] memory) {
        return _leaderboard;
    }

    // ---------------------------------------------------------------- internals

    function _newGame(address thief, address curator, Mode mode) private returns (uint256 gameId) {
        gameId = ++gameCount;
        Game storage g = _games[gameId];
        g.thief = thief;
        g.curator = curator;
        g.mode = mode;
        g.startedAt = uint64(block.timestamp);
        if (thief != address(0)) _gamesOf[thief].push(gameId);
        if (curator != address(0)) _gamesOf[curator].push(gameId);
    }

    function _startPlaying(Game storage g) private {
        g.stolen = _share(g, FHE.asEuint16(0));
        g.loot = _share(g, FHE.asEuint16(0));
        g.stage = Stage.Playing;
    }

    function _end(uint256 gameId, Game storage g) private {
        g.stage = Stage.Ended;
        for (uint256 w; w < 4; ++w) FHE.makePubliclyDecryptable(g.posts[w]);
        for (uint256 n; n < 3; ++n) FHE.makePubliclyDecryptable(g.spotted[n]);
        FHE.makePubliclyDecryptable(g.stolen);
        FHE.makePubliclyDecryptable(g.loot);
        emit GameEnded(gameId);
    }

    function _share(Game storage g, euint8 v) private returns (euint8) {
        FHE.allowThis(v);
        FHE.allow(v, g.thief);
        if (g.curator != address(0)) FHE.allow(v, g.curator);
        return v;
    }

    function _share(Game storage g, euint16 v) private returns (euint16) {
        FHE.allowThis(v);
        FHE.allow(v, g.thief);
        if (g.curator != address(0)) FHE.allow(v, g.curator);
        return v;
    }

    function _rank(uint256 gameId, address thief, uint16 loot) private {
        uint256 len = _leaderboard.length;
        if (len == LEADERBOARD_SIZE && loot <= _leaderboard[len - 1].loot) return;
        if (len < LEADERBOARD_SIZE) {
            _leaderboard.push(Entry(gameId, thief, loot));
            len++;
        } else {
            _leaderboard[len - 1] = Entry(gameId, thief, loot);
        }
        // Bubble the new entry up; earlier games keep their place on ties.
        for (uint256 i = len - 1; i > 0 && _leaderboard[i - 1].loot < _leaderboard[i].loot; --i) {
            Entry memory t = _leaderboard[i - 1];
            _leaderboard[i - 1] = _leaderboard[i];
            _leaderboard[i] = t;
        }
    }

    function _game(uint256 gameId) private view returns (Game storage g) {
        g = _games[gameId];
        if (g.stage == Stage.None) revert NoSuchGame();
    }

    function _clearValue(uint256 i) private pure returns (uint16) {
        return uint16(M.VALUES >> (16 * i));
    }

    function _adjacent(uint256 a, uint256 b) private pure returns (bool) {
        if (b == a + M.WIDTH || a == b + M.WIDTH) return true;
        if (b == a + 1) return b % M.WIDTH != 0;
        if (a == b + 1) return a % M.WIDTH != 0;
        return false;
    }

    function _watchOf(bytes memory watch, uint256 c) private pure returns (uint64 v) {
        assembly {
            v := shr(192, mload(add(add(watch, 32), mul(c, 8))))
        }
    }

    function _bitIndex(uint64 single) private pure returns (uint256 i) {
        if (single >= 1 << 32) {
            single >>= 32;
            i += 32;
        }
        if (single >= 1 << 16) {
            single >>= 16;
            i += 16;
        }
        if (single >= 1 << 8) {
            single >>= 8;
            i += 8;
        }
        if (single >= 1 << 4) {
            single >>= 4;
            i += 4;
        }
        if (single >= 1 << 2) {
            single >>= 2;
            i += 2;
        }
        if (single >= 1 << 1) i += 1;
    }
}
