import { client, sessions } from 'telegram';

/**
 * The single entry point to gramjs for this app.
 *
 * Everything here is reached through the package root rather than through a
 * subpath, and the reason is `serverExternalPackages` in next.config.ts: it
 * externalises the package by name, so `telegram` is required from node_modules
 * at runtime while `telegram/sessions` or `telegram/client/uploads` would still
 * be bundled. Mixing the two gives two copies of the same module.
 *
 * That matters because the gramjs API is built on `instanceof`. `uploadFile`
 * decides whether it may stream from disk with `file instanceof CustomFile`,
 * `_fileToMedia` recognises an already-uploaded handle with `instanceof
 * Api.InputFile`, and the client validates its own session the same way. With
 * two copies the class an importer constructs is not the class gramjs compares
 * against, every check quietly takes the wrong branch, and an upload dies on
 * "Could not create buffer from file [object Object]" — in one build and not the
 * next, with no source change between them, because it depends on how that
 * build happened to lay out its chunks.
 *
 * So: import gramjs from here, never from a `telegram/...` subpath.
 */

/** A file to upload, given as a path on disk rather than a buffer in memory. */
export const CustomFile = client.uploads.CustomFile;

/** Session serialised into the string form the app stores. */
export const StringSession = sessions.StringSession;
