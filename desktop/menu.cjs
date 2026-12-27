// macOS routes Copy, Paste, Undo and Select All through the application menu.
function menuTemplate(platform, appAction) {
  if (platform !== "darwin") return null;
  return [
    { role: "appMenu" },
    {
      label: "File",
      submenu: [
        appAction("New Message", "compose"),
        appAction("Sync Mail", "sync"),
        { type: "separator" },
        { role: "close" },
      ],
    },
    { role: "editMenu" },
    { role: "windowMenu" },
  ];
}

module.exports = { menuTemplate };
