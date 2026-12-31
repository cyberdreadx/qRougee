import { useParams, useNavigate } from 'react-router-dom';
import { useState, useEffect } from 'react';
import { Play, ExternalLink, Users, Music, Shield, Clock, Coins, UserPlus, UserCheck, EyeOff } from 'lucide-react';
import { formatDuration } from '../data/mockData';
import { usePlayer } from '../hooks/usePlayer';
import { useNftTracks } from '../hooks/useNftTracks';
import { useWallet } from '../hooks/useWallet';
import { useRougeChain } from '../hooks/useRougeChain';
import * as ext from '../utils/extensionSigner';
import TrackCard from '../components/TrackCard';
import { fixArtistLink } from '../utils/nameFixes';
import { getNetwork } from '../config/network';

export default function ArtistProfile() {
    const { id } = useParams<{ id: string }>();
    const navigate = useNavigate();
    const { play } = usePlayer();
    const { tracks, allTracksUnfiltered, hiddenTrackIds } = useNftTracks();
    const { walletKeys, isExtensionWallet } = useWallet();
    const rc = useRougeChain();

    const [followerCount, setFollowerCount] = useState(0);
    const [, setFollowingCount] = useState(0);
    const [isFollowing, setIsFollowing] = useState(false);
    const [followLoading, setFollowLoading] = useState(false);

    // id = artist name (URL-encoded)
    const artistName = fixArtistLink(decodeURIComponent(id || ''));

    // Check if this is the current user's own profile by looking at both track sources
    const allArtistTracks = allTracksUnfiltered.filter(t => t.artist === artistName);
    const isOwnProfile = !!(walletKeys && allArtistTracks.some(t => t.creator === walletKeys.publicKey));
    const artistTracks = isOwnProfile ? allArtistTracks : tracks.filter(t => t.artist === artistName);
    const songs = artistTracks.filter(t => t.audioUrl); // the rest are picture NFTs
    // Owner/wallet from the first track — safe (optional chaining) even with no tracks
    const walletAddress = artistTracks[0]?.owner || 'Unknown';

    // Fetch-on-mount artist stats. Inlined (not a useCallback) because walletAddress
    // is a locally-derived value the React Compiler can't preserve as a memo dep.
    // Hooks must run unconditionally, so this effect stays above the early return.
    useEffect(() => {
        if (!walletAddress || walletAddress === 'Unknown') return;
        let cancelled = false;
        (async () => {
            try {
                const s = await rc.social.getArtistStats(walletAddress, walletKeys?.publicKey);
                if (cancelled) return;
                setFollowerCount(s.followers);
                setFollowingCount(s.following);
                setIsFollowing(s.isFollowing);
            } catch { /* ignore */ }
        })();
        return () => { cancelled = true; };
    }, [walletAddress, walletKeys, rc]);

    const handleFollow = async () => {
        if (!walletKeys || !walletAddress || walletAddress === 'Unknown' || followLoading) return;
        setFollowLoading(true);
        try {
            const res = isExtensionWallet
                ? await ext.socialToggleFollow(walletKeys.publicKey, walletAddress)
                : await rc.social.toggleFollow(walletKeys, walletAddress);
            if (res.success) {
                const r = res as { following?: boolean; followers?: number };
                setIsFollowing(r.following ?? !isFollowing);
                setFollowerCount(r.followers ?? followerCount);
            }
        } catch { /* ignore */ }
        setFollowLoading(false);
    };

    const handlePlayAll = () => {
        if (songs.length > 0) {
            play(songs[0], songs);
        }
    };

    if (artistTracks.length === 0) {
        return (
            <div className="page-container">
                <div className="empty-state">
                    <Users size={48} />
                    <h3>Artist not found</h3>
                    <p>No tracks found for this artist on RougeChain.</p>
                    <button className="btn btn-primary" style={{ marginTop: 16 }} onClick={() => navigate('/')}>
                        Go Home
                    </button>
                </div>
            </div>
        );
    }

    // Derive artist profile from their tracks (safe past the empty-tracks guard)
    const coverUrl = artistTracks[0].coverUrl;
    const genres = [...new Set(artistTracks.map(t => t.genre).filter(g => g && g !== 'Unknown'))];
    const totalDuration = artistTracks.reduce((sum, t) => sum + t.duration, 0);
    const collections = new Set(artistTracks.map(t => t.collectionId).filter(Boolean));
    const tokenSymbols = [...new Set(artistTracks.map(t => t.tokenSymbol).filter(Boolean))];

    return (
        <div className="page-container">
            {/* Artist Header */}
            <div className="artist-profile-header">
                <div className="artist-profile-avatar">
                    <img src={coverUrl} alt={artistName} style={{ objectFit: 'cover' }} />
                </div>
                <div className="artist-profile-info">
                    <div className="artist-profile-type">
                        <Shield size={12} />
                        Artist on RougeChain
                    </div>
                    <h1 className="artist-profile-name">{artistName}</h1>
                    {genres.length > 0 && (
                        <p className="artist-profile-bio">
                            {genres.join(' · ')}
                        </p>
                    )}
                    <div className="artist-profile-meta">
                        <span><Music size={14} /> {songs.length} track{songs.length !== 1 ? 's' : ''}</span>
                        <span><Clock size={14} /> {formatDuration(totalDuration)} total</span>
                        <span><Users size={14} /> {followerCount} follower{followerCount !== 1 ? 's' : ''}</span>
                        <span>{collections.size} collection{collections.size !== 1 ? 's' : ''}</span>
                    </div>
                    <div className="artist-profile-actions">
                        {songs.length > 0 && (
                            <button className="btn btn-primary" onClick={handlePlayAll}>
                                <Play size={16} /> Play All
                            </button>
                        )}
                        {walletKeys && walletAddress !== 'Unknown' && (
                            <button
                                className={`btn ${isFollowing ? 'btn-secondary' : 'btn-primary'}`}
                                onClick={handleFollow}
                                disabled={followLoading}
                                style={{ gap: 6 }}
                            >
                                {isFollowing ? <UserCheck size={16} /> : <UserPlus size={16} />}
                                {isFollowing ? 'Following' : 'Follow'}
                            </button>
                        )}
                    </div>
                </div>
            </div>

            {/* On-Chain Info */}
            <div className="chain-info" style={{ marginBottom: 32, marginTop: 0 }}>
                <div className="chain-info-title">
                    <ExternalLink size={14} /> On-Chain Identity
                </div>
                <div className="chain-info-row">
                    <span className="chain-info-label">Wallet</span>
                    <span className="chain-info-value">{walletAddress}</span>
                </div>
                <div className="chain-info-row">
                    <span className="chain-info-label">Network</span>
                    <span className="chain-info-value">RougeChain {getNetwork().label}</span>
                </div>
                <div className="chain-info-row">
                    <span className="chain-info-label">Collections</span>
                    <span className="chain-info-value">{collections.size}</span>
                </div>
                <div className="chain-info-row">
                    <span className="chain-info-label">Tracks Minted</span>
                    <span className="chain-info-value">{artistTracks.length}</span>
                </div>
                {tokenSymbols.length > 0 && (
                    <div className="chain-info-row">
                        <span className="chain-info-label">Song Tokens</span>
                        <span className="chain-info-value">
                            <Coins size={12} style={{ verticalAlign: -1, marginRight: 4 }} />
                            {tokenSymbols.join(', ')}
                        </span>
                    </div>
                )}
            </div>

            {/* Discography */}
            <div className="section">
                <div className="section-header">
                    <h2>Discography</h2>
                </div>

                <div className="track-list">
                    <div className="track-list-header">
                        <span>#</span>
                        <span>Title</span>
                        <span>Collection</span>
                        <span>Duration</span>
                    </div>
                    {artistTracks.map((track, idx) => (
                        <div
                            key={track.id}
                            className="track-list-item"
                            onClick={() => navigate(`/track/${track.id}`)}
                        >
                            <span className="track-list-num">{idx + 1}</span>
                            <div className="track-list-info">
                                <div className="track-list-thumb" style={hiddenTrackIds.has(track.id) ? { opacity: 0.4 } : undefined}>
                                    <img src={track.coverUrl} alt={track.title} />
                                </div>
                                <div>
                                    <div className="track-list-name" style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                                        {track.title}
                                        {hiddenTrackIds.has(track.id) && (
                                            <span style={{
                                                fontSize: '0.65rem', padding: '1px 6px',
                                                background: 'rgba(234,179,8,0.15)', color: '#eab308',
                                                borderRadius: 4, display: 'inline-flex', alignItems: 'center', gap: 3,
                                            }}>
                                                <EyeOff size={10} /> Hidden
                                            </span>
                                        )}
                                    </div>
                                    <div className="track-list-artist-name">{track.genre}</div>
                                </div>
                            </div>
                            <span className="track-list-artist-name">{track.album}</span>
                            <span className="track-list-duration">{formatDuration(track.duration)}</span>
                        </div>
                    ))}
                </div>
            </div>

            {/* Popular Tracks as Cards */}
            {artistTracks.length > 2 && (
                <div className="section">
                    <div className="section-header">
                        <h2>Popular</h2>
                    </div>
                    <div className="track-grid">
                        {artistTracks.slice(0, 4).map(track => (
                            <TrackCard key={track.id} track={track} />
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}
