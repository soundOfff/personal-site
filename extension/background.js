// The toolbar button opens the side panel. Everything else lives in the panel and the content script.
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => {});

// A page cannot read its own zoom level, so the popover asks for it here.
chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.type !== 'library:zoom' || !sender.tab?.id) return false;
  chrome.tabs.getZoom(sender.tab.id).then(respond, () => respond(1));
  return true;
});
