// Keep the native dependency in a project-local Metro chunk. Resolving a lazy
// bare import through a Windows node_modules junction can yield a broken URL.
export { openDatabaseAsync } from "expo-sqlite";
