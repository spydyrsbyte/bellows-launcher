export function createTools(id, settings, openDatabase) {
  const databases = [settings.database ?? []].flat();
  return {
    settings,
    log: message => console.log(`[launcher] ${id}: ${message}`),
    openDatabase(name = databases[0]) {
      if (!databases.length) throw new Error('it needs a database, so add "database": "a-name" to its entry in launcher.json');
      if (!databases.includes(name)) throw new Error(`the database "${name}" is not listed in its entry in launcher.json`);
      return openDatabase(name);
    }
  };
}
