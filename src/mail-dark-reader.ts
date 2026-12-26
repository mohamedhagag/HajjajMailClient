import { enable, setFetchMethod } from "darkreader";

setFetchMethod(() => Promise.reject(new Error("Remote lookup disabled")));
enable({}, { disableStyleSheetsProxy: true });
