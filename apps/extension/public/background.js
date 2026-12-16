// Injects the content script on action click. activeTab is granted by that
// gesture, so no host permissions or broad content_scripts matches are needed.
chrome.action.onClicked.addListener(async (tab) => {
    if (!tab.id) return;
    try {
        await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            files: ["content.js"],
        });
    } catch (error) {
        console.error("Linguorithm could not run on this page.", error);
    }
});
