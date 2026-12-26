const { contextBridge, ipcRenderer } = require('electron');

const names = [
  'categories', 'saveCategory', 'archiveCategory', 'saveSubcategory', 'archiveSubcategory',
  'accounts', 'saveAccount', 'archiveAccount', 'removeAccount', 'transfers', 'addTransfer', 'removeTransfer',
  'saveBudget', 'recurring', 'saveRecurring', 'registerRecurring', 'skipRecurring', 'removeRecurring', 'goals', 'saveGoal', 'archiveGoal',
  'group', 'lastOperation', 'undo',
  'month', 'year', 'savings', 'history', 'recent', 'movement', 'add', 'update', 'remove',
  'receipts', 'chooseReceiptsDir', 'readReceipt', 'saveReceipt', 'linkReceipt', 'skipReceipt', 'photo',
  'readSpreadsheet', 'importContext', 'importMovements', 'undoImport',
  'isLocked', 'unlock', 'recover', 'resetCommand', 'preparePin', 'confirmPin', 'removePin', 'settings', 'setTheme', 'chooseBackupDir', 'keepBackupDir', 'backupNow', 'restore', 'share', 'openDropbox', 'newVersion', 'openDownload',
];

contextBridge.exposeInMainWorld(
  'api',
  Object.fromEntries(names.map((name) => [name, (...args) => ipcRenderer.invoke(name, ...args)])),
);
