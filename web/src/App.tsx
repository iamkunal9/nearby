import { useCallback, useEffect, useRef, useState } from "react";
import { ActivityPanel } from "./components/ActivityPanel";
import { ConfirmSendDialog } from "./components/ConfirmSendDialog";
import { useCards } from "./components/cards";
import { About, EmptyRoom, Hint } from "./components/Hint";
import { PencilIcon } from "./components/icons";
import { LinkDialog } from "./components/LinkDialog";
import { NoteDialog } from "./components/NoteDialog";
import { OfferDialog } from "./components/OfferDialog";
import { PeerArea } from "./components/PeerArea";
import { RadarField } from "./components/RadarField";
import { ReceiveDialog } from "./components/ReceiveDialog";
import { RenameDialog } from "./components/RenameDialog";
import { SettingsMenu } from "./components/SettingsMenu";
import { StatusMessages } from "./components/StatusMessages";
import {
  useDelayedFlag,
  useFileDrag,
  useLeaveWarning,
  useStrayFiles,
  useViewport,
  useWakeLock,
} from "./hooks/usePageGuards";
import { useNearby } from "./hooks/useNearby";
import { readDrop } from "./lib/files";
import { takeLinkCodeFromUrl } from "./lib/link";
import type { PeerInfo } from "./lib/protocol";
import { radarLayout, stageSize } from "./lib/radarLayout";
import { describeFailure, isFinished } from "./lib/transferStatus";
import { useStore, type InboxItem } from "./store/useStore";

// Renaming and brief network switches reconnect well within this.
const OFFLINE_GRACE_MS = 2000;

type OpenDialog =
  | { kind: "note"; peer: PeerInfo }
  | { kind: "confirm"; peer: PeerInfo; files: File[] }
  | { kind: "view"; itemId: string }
  | { kind: "rename" }
  | { kind: "link"; invitation: string | null };

export default function App() {
  const {
    myDeviceName,
    myDeviceType,
    connected,
    peers,
    transfers,
    recentlyFinished,
    offers,
    inbox,
    autoDownload,
    linkCode,
    linkedPeerIds,
    setAutoDownload,
    setLinkCode,
    setDeviceName,
    notify,
  } = useStore();
  const nearby = useNearby();
  const [dialog, setDialog] = useState<OpenDialog | null>(null);
  const dialogRef = useRef(dialog);
  dialogRef.current = dialog;
  const drafts = useRef<Map<string, string>>(new Map());
  const closeDialog = useCallback(() => setDialog(null), []);
  const openItem = useCallback((item: InboxItem) => setDialog({ kind: "view", itemId: item.id }), []);

  const openLink = useCallback(() => setDialog({ kind: "link", invitation: null }), []);
  useEffect(() => {
    function openInvitation() {
      const invitation = takeLinkCodeFromUrl();
      if (invitation) setDialog({ kind: "link", invitation });
    }
    openInvitation();
    // The link may be opened in a tab that is already here.
    window.addEventListener("hashchange", openInvitation);
    return () => window.removeEventListener("hashchange", openInvitation);
  }, []);

  const offline = useDelayedFlag(!connected, OFFLINE_GRACE_MS);
  const allTransfers = Object.values(transfers);
  const activeTransfers = allTransfers.filter((t) => !isFinished(t));
  const hasUnsavedFiles = inbox.some((item) => item.kind === "file" && !item.saved);
  useLeaveWarning(activeTransfers.length > 0 || hasUnsavedFiles);
  useWakeLock(activeTransfers.length > 0);

  const viewedItem = dialog?.kind === "view" ? inbox.find((item) => item.id === dialog.itemId) : undefined;
  // An offer never replaces a dialog in use: that would take the keyboard away
  // mid-sentence. It is mentioned there and opens afterwards.
  const offer = dialog ? undefined : offers[0];
  const waiting = offers[0] ? `${offers[0].peerName} wants to send you files. Finish here to answer.` : null;

  const explainOffline = useCallback(
    () => notify("You're offline, so nothing can be sent. This will work again once Nearby reconnects."),
    [notify]
  );

  const readFiles = useCallback(
    (data: DataTransfer): File[] => {
      const { files, folders } = readDrop(data);
      if (folders.length > 0) {
        const what = folders.length === 1 ? `“${folders[0]}” is a folder` : `${folders.length} of those are folders`;
        const rest = files.length > 0 ? " The other files are fine." : "";
        notify(`${what}. Folders can't be sent, so zip it first or select the files inside.${rest}`);
      }
      return files;
    },
    [notify]
  );

  const offerToSend = useCallback(
    (files: File[]) => {
      if (files.length === 0) return;
      if (offline) return explainOffline();
      if (peers.length === 0) return notify("No other device is here yet, so there's nobody to send this to.");
      if (peers.length > 1) return notify("Several devices are nearby. Drop files onto one, or select it to send.");
      setDialog({ kind: "confirm", peer: peers[0], files });
    },
    [offline, peers, notify, explainOffline]
  );
  useStrayFiles(
    useCallback((data: DataTransfer) => offerToSend(readFiles(data)), [offerToSend, readFiles]),
    offerToSend
  );

  function sendFiles(peer: PeerInfo, files: File[]) {
    // Choosing files can take minutes, long enough for the device to leave.
    if (!useStore.getState().peers.some((p) => p.id === peer.id)) {
      return notify(`${peer.name} isn't here any more. If it reloaded, it's back as a new device.`);
    }
    nearby.sendFiles(peer, files);
  }

  async function sendNote(peer: PeerInfo, text: string): Promise<string | null> {
    if (await nearby.sendText(peer, text)) {
      // The dialog may have been closed and a new note begun meanwhile.
      if (drafts.current.get(peer.id) === text) drafts.current.delete(peer.id);
      return null;
    }
    // The draft is what gets resent. A second "Try again" on a failed row would
    // deliver the note twice.
    const unsent = Object.values(useStore.getState().transfers).filter(
      (t) => t.kind === "text" && t.direction === "send" && t.peerId === peer.id && isFinished(t) && t.status !== "complete"
    );
    nearby.dismiss(unsent.map((t) => t.id));
    const failed = unsent.find((t) => t.status === "failed");
    const current = dialogRef.current;
    const stillOpen = current?.kind === "note" && current.peer.id === peer.id;
    if (failed && !stillOpen) notify(`Your note to ${peer.name} wasn't delivered. Open it again to retry; your text is kept.`);
    return failed ? describeFailure(failed) : "It was cancelled.";
  }

  const pendingOffers = offers.map((offer) => offer.batchId).join(" ");
  const { batches, notes } = useCards(transfers, inbox, pendingOffers);
  // A batch in progress keeps its finished files so the ring covers all of it.
  const activeBatches = new Set(activeTransfers.map((t) => t.batchId));
  const bubbleTransfers = allTransfers.filter((t) => activeBatches.has(t.batchId) || recentlyFinished[t.id]);

  const viewport = useViewport();
  const hasPanel = batches.length > 0 || notes.length > 0;
  const isSideBySide = viewport.width >= 768;
  const radar = radarLayout(viewport, hasPanel, peers.length);
  // Where the ring sits once a phone's panel is open, so opening it moves nothing.
  const spare = radar && !isSideBySide ? stageSize(viewport, true).height - radar.above - radar.below : 0;
  const isDialogOpen = dialog !== null || offers.length > 0;
  const isDropping = useFileDrag() && !offline && !isDialogOpen && peers.length > 0;
  const emptyRadius = Math.min(150, Math.round(viewport.height * 0.15));

  return (
    <div className="h-screen [height:100dvh] bg-canvas text-ink flex flex-col overflow-hidden">
      <header className="shrink-0 h-[calc(72px+env(safe-area-inset-top))] flex items-center justify-between pt-[env(safe-area-inset-top)] pl-[max(1.25rem,env(safe-area-inset-left))] pr-[max(1.25rem,env(safe-area-inset-right))] sm:px-9">
        <h1 className="font-serif text-[21px] md:text-[23px]">
          near<em className="not-italic text-accent-strong">by</em>
        </h1>
        <SettingsMenu autoDownload={autoDownload} onAutoDownloadChange={setAutoDownload} />
      </header>

      <div role="status">
        {offline && (
          <p className="mx-5 sm:mx-auto sm:max-w-lg mb-2 rounded-xl border border-alert bg-canvas-raised px-4 py-2.5 text-[14px]">
            <span className="font-semibold text-alert">You're offline.</span> Reconnecting… Sending is paused until then.
            Check that Wi‑Fi is on.
          </p>
        )}
      </div>

      <div className="relative flex-1 min-h-0 flex flex-col md:flex-row">
        <div className="flex-1 min-h-0 min-w-0 flex flex-col">
          <main tabIndex={-1} className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden outline-none px-2 sm:px-3 max-md:[mask-image:linear-gradient(to_top,transparent,black_20px)]">
            {/* Phones pin this to the top so devices stay put when the panel opens below. */}
            <div className={`min-h-full flex flex-col items-center gap-3 pb-3 md:justify-center ${peers.length === 0 && !hasPanel ? "justify-center" : ""} ${radar ? "" : "pt-2 px-2"}`}
              style={{ paddingTop: spare > 0 ? spare / 2 : undefined }}
            >
              {peers.length === 0 ? (
                <>
                  <div className="relative shrink-0 w-full mt-2" style={{ height: emptyRadius * 2 + 16 }}>
                    <RadarField radius={emptyRadius} you={isSideBySide ? 72 : 56} top={emptyRadius + 4} still={offline} />
                  </div>
                  {/* The banner already says all there is to say. */}
                  {!offline && (
                    <div className="px-4">
                      <EmptyRoom connected={connected} onLink={openLink} />
                    </div>
                  )}
                  <About />
                </>
              ) : (
                <PeerArea
                  myDeviceType={myDeviceType}
                  peers={peers}
                  radar={radar}
                  transfers={bubbleTransfers}
                  offline={offline}
                  isDropping={isDropping}
                  suspended={isDialogOpen}
                  hint={
                    // A phone with the panel open has better uses for the space.
                    !offline && (isSideBySide || !hasPanel) && (radar || viewport.height >= 500) ? (
                      <Hint peers={peers} canDrag={myDeviceType === "desktop"} isDropping={isDropping} />
                    ) : null
                  }
                  onSendFiles={sendFiles}
                  onDropFiles={(peer, data) => {
                    const files = readFiles(data);
                    if (files.length > 0) sendFiles(peer, files);
                  }}
                  onNote={(peer) => setDialog({ kind: "note", peer })}
                  onBlocked={explainOffline}
                />
              )}
            </div>
          </main>
          <StatusMessages dialogOpen={isDialogOpen} />
          <footer
            className={`shrink-0 pl-[max(1.25rem,env(safe-area-inset-left))] pr-5 sm:px-9 pt-0.5 text-[13px] text-ink-soft flex items-center ${
              hasPanel ? "pb-0.5 md:pb-2" : "pb-[max(0.375rem,env(safe-area-inset-bottom))]"
            }`}
          >
            <span className="shrink-0">Visible as&nbsp;</span>
            <button
              type="button"
              onClick={() => setDialog({ kind: "rename" })}
              aria-label={`Rename this device, now ${myDeviceName}`}
              className="min-h-[44px] min-w-0 flex items-center gap-1.5 font-serif text-[15px] text-ink hover:text-accent-strong"
            >
              <span className="truncate text-left" title={myDeviceName}>
                {myDeviceName}
              </span>
              <PencilIcon className="w-3.5 h-3.5 shrink-0 text-ink-soft" />
            </button>
            <button
              type="button"
              onClick={openLink}
              className="ml-auto pl-4 shrink-0 min-h-[44px] underline decoration-edge underline-offset-4 hover:text-accent-strong"
            >
              {linkCode ? "Linked devices" : "Can't see a device?"}
            </button>
          </footer>
        </div>
        <ActivityPanel
          batches={batches}
          notes={notes}
          peers={peers}
          offline={offline}
          deviceType={myDeviceType}
          roomy={isSideBySide && viewport.height >= 600}
          onOpenItem={openItem}
          cancel={nearby.cancel}
          retry={nearby.retry}
          dismiss={nearby.dismiss}
        />
      </div>

      {isDropping && peers.length === 1 && (
        <div
          aria-hidden="true"
          className="fixed inset-2 z-30 rounded-[20px] border-2 border-dashed border-accent bg-[rgba(213,96,47,0.07)] pointer-events-none animate-land"
        />
      )}

      {offer && (
        <OfferDialog
          key={offer.batchId}
          offer={offer}
          moreWaiting={offers.length - 1}
          deviceType={myDeviceType}
          onAccept={(destination) => nearby.acceptOffer(offer.batchId, destination)}
          onDecline={() => nearby.declineOffer(offer.batchId)}
        />
      )}
      {dialog?.kind === "note" && (
        <NoteDialog
          peer={dialog.peer}
          draft={drafts.current.get(dialog.peer.id) ?? ""}
          offline={offline}
          enterSends={myDeviceType === "desktop"}
          waiting={waiting}
          onDraftChange={(text) => drafts.current.set(dialog.peer.id, text)}
          onSend={(text) => sendNote(dialog.peer, text)}
          onClose={closeDialog}
        />
      )}
      {dialog?.kind === "confirm" && (
        <ConfirmSendDialog
          peer={dialog.peer}
          files={dialog.files}
          waiting={waiting}
          onSend={() => {
            sendFiles(dialog.peer, dialog.files);
            closeDialog();
          }}
          onClose={closeDialog}
        />
      )}
      {dialog?.kind === "rename" && (
        <RenameDialog name={myDeviceName} waiting={waiting} onRename={setDeviceName} onClose={closeDialog} />
      )}
      {dialog?.kind === "link" && (
        <LinkDialog
          code={linkCode}
          invitation={dialog.invitation}
          linkedPeers={peers.filter((peer) => linkedPeerIds.includes(peer.id))}
          waiting={waiting}
          onChange={setLinkCode}
          onClose={closeDialog}
        />
      )}
      {viewedItem && <ReceiveDialog item={viewedItem} waiting={waiting} onClose={closeDialog} />}
    </div>
  );
}
