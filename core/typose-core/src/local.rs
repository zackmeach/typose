//! Local-link capabilities. Capture is part of an explicit manual open; markup only uses the held root.
//! Every later open walks one component at a time without following reparses. The display path is never opened.
use std::fs::File;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use crate::budget::{OverBudget, Reservation};

pub mod folder;

const MAX_UNITS: usize = 32_767;
const MAX_BYTES: usize = 3 * MAX_UNITS;
const ROUTE_FIXED: u64 = 256;
// Absolute-path work, two normalized strings, a result path, and one UTF-16 component at a time.
const WORK_BYTES: u64 = (8 * MAX_BYTES + 64 * 1024) as u64;

#[derive(Debug)]
pub enum LocalError {
    Refused(&'static str),
    Io(io::Error),
    Memory(OverBudget),
}

impl std::fmt::Display for LocalError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Refused(why) => f.write_str(why),
            Self::Io(e) => f.write_str(&crate::store::plain_io(e)),
            Self::Memory(e) => e.fmt(f),
        }
    }
}

impl std::error::Error for LocalError {}

impl From<io::Error> for LocalError {
    fn from(e: io::Error) -> Self {
        Self::Io(e)
    }
}

impl From<OverBudget> for LocalError {
    fn from(e: OverBudget) -> Self {
        Self::Memory(e)
    }
}

#[derive(Debug)]
struct Root {
    #[cfg(windows)]
    file: File,
    drive: u8,
    /// Selected directory boundary, absent for the legacy manual-file drive capability.
    folder: Option<FolderScope>,
    /// A manual file's own folder, recorded at capture, with its charge: how far a relative target reaches from that file
    /// and from every document opened through its links. Absent for a selected folder.
    own: Option<(String, Reservation)>,
}

#[derive(Debug)]
struct FolderScope {
    id: String,
    base: String,
    label: String,
    _charge: Reservation,
}

#[cfg(all(windows, feature = "test-hooks"))]
impl Drop for Root {
    fn drop(&mut self) {
        self.folder = None; // its charge goes back before the count
        self.own = None;
        crate::hooks::HANDLES.fetch_sub(1, std::sync::atomic::Ordering::Relaxed);
    }
}

/// Whether a route opens a file of this name, by its type.
type NameRule = fn(&str) -> bool;

/// A logical drive root captured during manual open, and a normalized route under that immutable handle.
/// Each route pays for its path and conservatively for the small shared root allocation too.
#[derive(Debug)]
pub struct LocalRoute {
    root: Arc<Root>,
    path: PathBuf,
    node: Option<u32>,
    /// Set when a document or a tool call wrote the last name: the route's rule for a file's name, which an open
    /// applies to the name of the file it reaches as well, and the words it refuses with.
    written: Option<(NameRule, &'static str)>,
    // Last, so path/root memory is released before its charge.
    charge: Reservation,
}

impl LocalRoute {
    /// Call only during explicit manual open. Failure disables local links, not the manual document.
    pub fn capture(path: &Path, source: &File) -> Result<Self, LocalError> {
        #[cfg(windows)]
        {
            let _work = Reservation::new(WORK_BYTES)?;
            let text = path.to_str().ok_or(LocalError::Refused("local path is not Unicode"))?;
            bounded(text)?;
            reject_namespace(text)?;
            if text.as_bytes().get(1) == Some(&b':') && !matches!(text.as_bytes().get(2), Some(b'/' | b'\\')) {
                return Err(LocalError::Refused("drive-relative paths are not supported"));
            }
            let absolute = std::path::absolute(path)?;
            let text = absolute.to_str().ok_or(LocalError::Refused("local path is not Unicode"))?;
            let drive = absolute_drive(text)?;
            let normalized = normalize(&format!("{}:\\source", drive as char), drive, text)?;
            let charge = Reservation::new(ROUTE_FIXED + MAX_BYTES as u64)?;
            let own_charge = Reservation::new(own_folder(&normalized).len() as u64)?;
            let own = own_folder(&normalized).to_owned();
            // The original handle can differ from today's path after a manual-open race. Prove it too, before
            // caching a capability whose later identity checks will query that original handle.
            native::prove_source(source)?;
            // This by-path root open is permitted only here, in the explicit manual-open phase. A remote or
            // unproved root is discarded; no future markup operation retries it or opens a DOS path.
            let file = native::root(drive)?;
            let opened = native::walk(&file, &normalized)?;
            if native::identity(&opened)? != native::identity(source)? {
                return Err(LocalError::Refused("the source route changed while opening"));
            }
            #[cfg(feature = "test-hooks")]
            crate::hooks::HANDLES.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
            let root = Root { file, drive, folder: None, own: Some((own, own_charge)) };
            Ok(Self::make(Arc::new(root), normalized, charge))
        }
        #[cfg(not(windows))]
        {
            let _ = (path, source);
            Err(LocalError::Refused("local file links are not supported on this platform"))
        }
    }

    /// Decoded local paths only: URI/scheme/percent classification belongs to the caller. No filesystem access. A path
    /// with a drive is absolute and never resolves under this route's root, whatever its source: it opens only through
    /// the open folder it lies in, of `roots` (`folder::Folder::link_route`). So does a relative one, from a manual
    /// file or a document opened through its links, that lies outside that file's own folder.
    pub fn resolve(&self, target: &str, roots: &[&folder::Folder]) -> Result<Self, LocalError> {
        if target.as_bytes().get(1) == Some(&b':') {
            return folder::Folder::link_route(roots, target);
        }
        let _work = Reservation::new(WORK_BYTES)?;
        let base = self.path.to_str().expect("captured Unicode path");
        let path = if let Some(folder) = &self.root.folder {
            scoped_normalize(base, self.root.drive, &folder.base, target)?
        } else {
            normalize(base, self.root.drive, target)?
        };
        if let Some((own, _)) = &self.root.own
            && relative_to(own, &path).is_err()
        {
            return folder::Folder::link_route(roots, &path);
        }
        let charge = Reservation::new(ROUTE_FIXED + MAX_BYTES as u64)?;
        Ok(Self::make(Arc::clone(&self.root), path, charge))
    }

    pub fn try_clone(&self) -> Result<Self, LocalError> {
        let mut charge = Reservation::new(self.charge.bytes())?;
        let path = self.path.clone();
        charge.shrink(charge.bytes().saturating_sub(ROUTE_FIXED + path.capacity() as u64));
        Ok(Self { root: Arc::clone(&self.root), path, node: self.node, written: self.written, charge })
    }

    /// The last name was written by a document or a tool call, not read from a listing or a manual open, and `rule`
    /// accepted it: an open refuses with `refusal` when `rule` refuses the own name of the file it reaches.
    pub(crate) fn written(mut self, rule: NameRule, refusal: &'static str) -> Self {
        self.written = Some((rule, refusal));
        self
    }

    /// Rewalk the original route for every initial open, identity check and Reload. Never use `path()` for I/O.
    pub fn open(&self) -> Result<File, LocalError> {
        #[cfg(windows)]
        {
            let file = if let Some(folder) = &self.root.folder {
                let path = self.path.to_str().expect("captured Unicode path");
                let relative = relative_to(&folder.base, path)?;
                native::walk_relative(&self.root.file, relative, false)
            } else {
                native::walk(&self.root.file, self.path.to_str().expect("captured Unicode path"))
            }?;
            let name = self.path.to_str().expect("captured Unicode path").rsplit('\\').next().unwrap_or_default();
            // Only a name holding `~` can be an alias Windows made.
            if let Some((rule, refusal)) = self.written.filter(|_| name.contains('~')) {
                native::named(&file, rule, refusal)?;
            }
            Ok(file)
        }
        #[cfg(not(windows))]
        {
            Err(LocalError::Refused("local file links are not supported on this platform"))
        }
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn folder_scope(&self) -> Option<(&str, &str, &str)> {
        self.root.folder.as_ref().map(|f| (f.id.as_str(), f.label.as_str(), f.base.as_str()))
    }

    pub fn folder_node(&self) -> Option<u32> {
        self.node
    }

    pub fn folder_relative(&self) -> Option<&str> {
        let (_, _, base) = self.folder_scope()?;
        relative_to(base, self.path.to_str()?).ok()
    }

    /// Compare proved-local handles without truncating ReFS's 128-bit identity to the manual FileId contract.
    pub fn same_file(&self, a: &File, b: &File) -> Result<bool, LocalError> {
        #[cfg(windows)]
        {
            Ok(native::identity(a)? == native::identity(b)?)
        }
        #[cfg(not(windows))]
        {
            let _ = (a, b);
            Err(LocalError::Refused("local file links are not supported on this platform"))
        }
    }

    pub fn charged(&self) -> u64 {
        self.charge.bytes()
    }

    fn make(root: Arc<Root>, text: String, mut charge: Reservation) -> Self {
        let path = PathBuf::from(text);
        charge.shrink(charge.bytes().saturating_sub(ROUTE_FIXED + path.capacity() as u64));
        Self { root, path, node: None, written: None, charge }
    }
}

fn relative_to<'a>(boundary: &str, path: &'a str) -> Result<&'a str, LocalError> {
    let prefix = boundary.trim_end_matches('\\');
    if path.len() <= prefix.len()
        || !path.get(..prefix.len()).is_some_and(|p| p.eq_ignore_ascii_case(prefix))
        || path.as_bytes()[prefix.len()] != b'\\'
    {
        return Err(LocalError::Refused("local path escapes the selected folder"));
    }
    Ok(&path[prefix.len() + 1..])
}

fn scoped_normalize(base: &str, drive: u8, boundary: &str, target: &str) -> Result<String, LocalError> {
    bounded(target)?;
    reject_namespace(target)?;
    let target = target.replace('/', "\\");
    let boundary = boundary.trim_end_matches('\\');
    let (mut out, rest) = if target.as_bytes().get(1) == Some(&b':') {
        if target.as_bytes()[0].to_ascii_uppercase() != drive {
            return Err(LocalError::Refused("other drives are not supported"));
        }
        (boundary.to_owned(), relative_to(boundary, &target)?)
    } else if let Some(rest) = target.strip_prefix('\\') {
        (boundary.to_owned(), rest)
    } else {
        let parent = base.rfind('\\').ok_or(LocalError::Refused("invalid captured source path"))?;
        (base[..parent].to_owned(), target.as_str())
    };
    for name in rest.split('\\') {
        match name {
            "" | "." => {}
            ".." => {
                if out.len() <= boundary.len() {
                    return Err(LocalError::Refused("local path escapes the selected folder"));
                }
                out.truncate(out.rfind('\\').expect("selected folder"));
            }
            _ => {
                component(name)?;
                out.push('\\');
                out.push_str(name);
            }
        }
    }
    bounded(&out)?;
    relative_to(boundary, &out)?;
    Ok(out)
}

fn bounded(text: &str) -> Result<(), LocalError> {
    if text.is_empty() || text.len() > MAX_BYTES || text.encode_utf16().count() > MAX_UNITS {
        return Err(LocalError::Refused("local path is empty or too long"));
    }
    if text.chars().any(|c| c <= '\u{1f}' || matches!(c, '<' | '>' | '"' | '|' | '?' | '*')) {
        return Err(LocalError::Refused("local path contains an invalid character"));
    }
    Ok(())
}

fn reject_namespace(text: &str) -> Result<(), LocalError> {
    let mut chars = text.chars();
    let slash = |c| matches!(c, '/' | '\\');
    if chars.next().is_some_and(slash) && chars.next().is_some_and(slash) {
        return Err(LocalError::Refused("network and device paths are not supported"));
    }
    // The question marks are invalid characters too; keep the namespace refusal independent of that rule.
    if text.starts_with(r"\??\") || text.starts_with("/??/") {
        return Err(LocalError::Refused("device paths are not supported"));
    }
    Ok(())
}

/// A normalized file path's folder; the drive's root for a file at the root.
#[cfg(windows)]
fn own_folder(path: &str) -> &str {
    &path[..path.rfind('\\').map_or(3, |end| end.max(3))]
}

#[cfg(windows)]
fn absolute_drive(text: &str) -> Result<u8, LocalError> {
    bounded(text)?;
    reject_namespace(text)?;
    let bytes = text.as_bytes();
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' && matches!(bytes[2], b'/' | b'\\') {
        Ok(bytes[0].to_ascii_uppercase())
    } else {
        Err(LocalError::Refused("an absolute local drive path is required"))
    }
}

fn component(name: &str) -> Result<(), LocalError> {
    if name.is_empty() || name.ends_with(['.', ' ']) || name.contains(':') || name.encode_utf16().count() > 255 {
        return Err(LocalError::Refused("ambiguous or unsupported local path component"));
    }
    let stem = name.split('.').next().unwrap_or_default().trim_end_matches(' ');
    let number =
        stem.get(..3).filter(|p| p.eq_ignore_ascii_case("COM") || p.eq_ignore_ascii_case("LPT")).map(|_| &stem[3..]);
    if ["CON", "PRN", "AUX", "NUL", "CONIN$", "CONOUT$", "CLOCK$"].iter().any(|n| stem.eq_ignore_ascii_case(n))
        || number
            .is_some_and(|n| matches!(n, "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³"))
    {
        return Err(LocalError::Refused("device names are not supported"));
    }
    Ok(())
}

/// Win32-style lexical dot normalization under the captured logical root (including a SUBST root).
fn normalize(base: &str, drive: u8, target: &str) -> Result<String, LocalError> {
    bounded(target)?;
    reject_namespace(target)?;
    let target = target.replace('/', "\\");
    let bytes = target.as_bytes();
    let (rooted, rest) = if bytes.get(1) == Some(&b':') {
        if !bytes[0].is_ascii_alphabetic() || bytes.get(2) != Some(&b'\\') {
            return Err(LocalError::Refused("drive-relative paths are not supported"));
        }
        if bytes[0].to_ascii_uppercase() != drive {
            return Err(LocalError::Refused("other drives are not supported"));
        }
        (true, &target[3..])
    } else if let Some(rest) = target.strip_prefix('\\') {
        (true, rest)
    } else {
        (false, target.as_str())
    };
    let mut out = String::with_capacity(MAX_BYTES);
    out.push(drive as char);
    out.push_str(":\\");
    if !rooted {
        let parent = base.rfind('\\').ok_or(LocalError::Refused("invalid captured source path"))?;
        if parent > 2 {
            out.push_str(&base[3..parent]);
        }
    }
    for name in rest.split('\\') {
        match name {
            "" | "." => continue,
            ".." => {
                if out.len() <= 3 {
                    return Err(LocalError::Refused("local path escapes the drive root"));
                }
                let last = out.rfind('\\').expect("drive root");
                out.truncate(last.max(3));
            }
            _ => {
                component(name)?;
                let separator = usize::from(out.len() > 3);
                if out.len() + separator + name.len() > MAX_BYTES {
                    return Err(LocalError::Refused("local path is too long"));
                }
                if separator > 0 {
                    out.push('\\');
                }
                out.push_str(name);
            }
        }
    }
    bounded(&out)?;
    if out.len() <= 3 {
        return Err(LocalError::Refused("a local file is required"));
    }
    out.shrink_to_fit();
    Ok(out)
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::os::windows::fs::OpenOptionsExt;
    use std::os::windows::io::{AsRawHandle, FromRawHandle};
    use std::ptr::{null, null_mut};
    use windows_sys::Wdk::Foundation::OBJECT_ATTRIBUTES;
    use windows_sys::Wdk::Storage::FileSystem::{
        FILE_DIRECTORY_FILE, FILE_NON_DIRECTORY_FILE, FILE_OPEN, FILE_OPEN_NO_RECALL, FILE_OPEN_REPARSE_POINT,
        FILE_SYNCHRONOUS_IO_NONALERT, FileFsDeviceInformation, NtCreateFile, NtQueryVolumeInformationFile,
    };
    use windows_sys::Wdk::System::SystemServices::{
        FILE_CHARACTERISTIC_WEBDAV_DEVICE, FILE_FS_DEVICE_INFORMATION, FILE_REMOTE_DEVICE, FILE_REMOTE_DEVICE_VSMB,
    };
    use windows_sys::Win32::Foundation::{
        HANDLE, INVALID_HANDLE_VALUE, OBJ_CASE_INSENSITIVE, RtlNtStatusToDosError, UNICODE_STRING,
    };
    use windows_sys::Win32::Security::{SECURITY_QUALITY_OF_SERVICE, SecurityIdentification};
    use windows_sys::Win32::Storage::FileSystem::{
        FILE_ATTRIBUTE_OFFLINE, FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS, FILE_ATTRIBUTE_RECALL_ON_OPEN,
        FILE_ATTRIBUTE_REPARSE_POINT, FILE_ATTRIBUTE_TAG_INFO, FILE_DEVICE_DISK, FILE_FLAG_BACKUP_SEMANTICS,
        FILE_FLAG_OPEN_NO_RECALL, FILE_FLAG_OPEN_REPARSE_POINT, FILE_GENERIC_READ, FILE_ID_INFO, FILE_LIST_DIRECTORY,
        FILE_READ_ATTRIBUTES, FILE_SHARE_DELETE, FILE_SHARE_READ, FILE_SHARE_WRITE, FILE_TRAVERSE, FILE_TYPE_DISK,
        FileAttributeTagInfo, FileIdInfo, FileNormalizedNameInfo, GetFileInformationByHandleEx, GetFileType,
        SECURITY_IDENTIFICATION, SYNCHRONIZE,
    };
    use windows_sys::Win32::System::IO::IO_STATUS_BLOCK;

    const SHARE: u32 = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
    /// `named`'s FILE_NAME_INFO, in 4-byte words for its alignment: the name's length, then a name from the volume's
    /// root of at most `MAX_UNITS` UTF-16 units, the most a handle's name can have.
    const NAME_WORDS: usize = 1 + MAX_UNITS.div_ceil(2);

    #[cfg(test)]
    thread_local! { pub(super) static OPENS: std::cell::RefCell<Vec<String>> = const { std::cell::RefCell::new(Vec::new()) }; }
    // How many times `named` asked a handle for its name, on this thread.
    #[cfg(test)]
    thread_local! { pub(super) static NAMED: std::cell::Cell<u32> = const { std::cell::Cell::new(0) }; }

    pub(super) fn root(drive: u8) -> Result<File, LocalError> {
        root_access(drive, false)
    }

    pub(super) fn listing_root(drive: u8) -> Result<File, LocalError> {
        root_access(drive, true)
    }

    fn root_access(drive: u8, list: bool) -> Result<File, LocalError> {
        let file = std::fs::OpenOptions::new()
            .access_mode(
                FILE_TRAVERSE | FILE_READ_ATTRIBUTES | SYNCHRONIZE | if list { FILE_LIST_DIRECTORY } else { 0 },
            )
            .share_mode(SHARE)
            .custom_flags(FILE_FLAG_BACKUP_SEMANTICS | FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_OPEN_NO_RECALL)
            .security_qos_flags(SECURITY_IDENTIFICATION)
            .open(format!("{}:\\", drive as char))?;
        check(&file, true)?;
        prove_local(&file)?;
        Ok(file)
    }

    pub(super) fn prove_source(file: &File) -> Result<(), LocalError> {
        prove_local(file)?;
        check(file, false)
    }

    fn prove_local(file: &File) -> Result<(), LocalError> {
        // Query each actual held handle, never a drive-name prefix. Only the explicit manual-open phase calls this.
        // https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/nf-ntifs-ntqueryvolumeinformationfile
        let mut info: FILE_FS_DEVICE_INFORMATION = unsafe { std::mem::zeroed() };
        let mut iosb = IO_STATUS_BLOCK::default();
        let size = size_of::<FILE_FS_DEVICE_INFORMATION>();
        let status = unsafe {
            NtQueryVolumeInformationFile(
                file.as_raw_handle() as _,
                &mut iosb,
                (&mut info as *mut FILE_FS_DEVICE_INFORMATION).cast(),
                size as u32,
                FileFsDeviceInformation,
            )
        };
        status_ok(status)?;
        status_ok(unsafe { iosb.Anonymous.Status })?;
        if iosb.Information < size
            || info.DeviceType != FILE_DEVICE_DISK
            || info.Characteristics & (FILE_REMOTE_DEVICE | FILE_REMOTE_DEVICE_VSMB | FILE_CHARACTERISTIC_WEBDAV_DEVICE)
                != 0
        {
            return Err(LocalError::Refused("the source drive is not a proved local disk"));
        }
        Ok(())
    }

    pub(super) fn walk(root: &File, path: &str) -> Result<File, LocalError> {
        walk_relative(root, &path[3..], false)
    }

    pub(super) fn walk_relative(root: &File, relative: &str, final_directory: bool) -> Result<File, LocalError> {
        if relative.is_empty() && final_directory {
            return Ok(root.try_clone()?);
        }
        let mut names = relative.split('\\').peekable();
        let mut parent: Option<File> = None;
        while let Some(name) = names.next() {
            let directory = names.peek().is_some() || final_directory;
            let next =
                child(parent.as_ref().unwrap_or(root), name, directory, final_directory && names.peek().is_none())?;
            if names.peek().is_none() {
                return Ok(next);
            }
            parent = Some(next);
        }
        Err(LocalError::Refused("a local file is required"))
    }

    fn child(parent: &File, name: &str, directory: bool, list: bool) -> Result<File, LocalError> {
        component(name)?;
        #[cfg(test)]
        OPENS.with(|opens| opens.borrow_mut().push(name.to_owned()));
        let mut wide = [0u16; 255];
        let mut units = 0;
        for unit in name.encode_utf16() {
            wide[units] = unit;
            units += 1;
        }
        let text =
            UNICODE_STRING { Length: (units * 2) as u16, MaximumLength: (units * 2) as u16, Buffer: wide.as_mut_ptr() };
        let qos = SECURITY_QUALITY_OF_SERVICE {
            Length: size_of::<SECURITY_QUALITY_OF_SERVICE>() as u32,
            ImpersonationLevel: SecurityIdentification,
            ContextTrackingMode: 0,
            EffectiveOnly: true,
        };
        let attrs = OBJECT_ATTRIBUTES {
            Length: size_of::<OBJECT_ATTRIBUTES>() as u32,
            RootDirectory: parent.as_raw_handle() as _,
            ObjectName: &text,
            Attributes: OBJ_CASE_INSENSITIVE,
            SecurityDescriptor: null(),
            SecurityQualityOfService: &qos,
        };
        let mut iosb = IO_STATUS_BLOCK::default();
        let mut handle: HANDLE = null_mut();
        let access = if directory {
            FILE_TRAVERSE | FILE_READ_ATTRIBUTES | SYNCHRONIZE | if list { FILE_LIST_DIRECTORY } else { 0 }
        } else {
            FILE_GENERIC_READ
        };
        let kind = if directory { FILE_DIRECTORY_FILE } else { FILE_NON_DIRECTORY_FILE };
        // Qualified Windows rejects NO_RECALL with DIRECTORY_FILE. OPEN_REPARSE_POINT and the tag check still
        // prevent following a directory reparse; regular files retain NO_RECALL as well.
        let no_recall = if directory { 0 } else { FILE_OPEN_NO_RECALL };
        // One relative component makes OPEN_REPARSE_POINT cover the only component the kernel can traverse.
        // Inspect its returned handle explicitly; do not depend on the interaction with OBJ_DONT_REPARSE.
        // https://learn.microsoft.com/en-us/windows-hardware/drivers/ddi/ntifs/nf-ntifs-ntcreatefile
        let status = unsafe {
            NtCreateFile(
                &mut handle,
                access,
                &attrs,
                &mut iosb,
                null(),
                0,
                SHARE,
                FILE_OPEN,
                kind | FILE_OPEN_REPARSE_POINT | no_recall | FILE_SYNCHRONOUS_IO_NONALERT,
                null(),
                0,
            )
        };
        if handle.is_null() || handle == INVALID_HANDLE_VALUE {
            status_ok(status)?;
            return Err(LocalError::Refused("native local open returned no handle"));
        }
        let file = unsafe { File::from_raw_handle(handle.cast()) };
        status_ok(status)?;
        status_ok(unsafe { iosb.Anonymous.Status })?;
        check(&file, directory)?;
        Ok(file)
    }

    /// A walk opens a name's 8.3 alias as its long-named file. So the route's `rule` must accept the opened file's own
    /// name too; else the open refuses with `refusal`, as it does for an own name that isn't Unicode. The name is read
    /// from the opened handle (its normalized name, long names throughout), never by path. A name that can't be read
    /// fails the open with that error.
    pub(super) fn named(file: &File, rule: NameRule, refusal: &'static str) -> Result<(), LocalError> {
        #[cfg(test)]
        NAMED.set(NAMED.get() + 1);
        let _charge = Reservation::new(4 * NAME_WORDS as u64)?;
        let mut info = vec![0u32; NAME_WORDS];
        // https://learn.microsoft.com/en-us/windows/win32/api/winbase/nf-winbase-getfileinformationbyhandleex
        if unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle() as _,
                FileNormalizedNameInfo,
                info.as_mut_ptr().cast(),
                (4 * NAME_WORDS) as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error().into());
        }
        let units = (info[0] as usize / 2).min(2 * (NAME_WORDS - 1));
        let path = unsafe { std::slice::from_raw_parts(info[1..].as_ptr().cast::<u16>(), units) };
        let own = path.rsplit(|&unit| unit == u16::from(b'\\')).next().unwrap_or_default();
        // Its text: at most 3 bytes a unit, in a String whose growth can double that, and allocates 8 bytes at least.
        let _text = Reservation::new(6 * own.len() as u64 + 8)?;
        if !String::from_utf16(own).is_ok_and(|own| rule(&own)) {
            return Err(LocalError::Refused(refusal));
        }
        Ok(())
    }

    fn status_ok(status: i32) -> Result<(), LocalError> {
        if status == 0 {
            return Ok(());
        }
        if status < 0 {
            return Err(io::Error::from_raw_os_error(unsafe { RtlNtStatusToDosError(status) } as i32).into());
        }
        Err(LocalError::Refused("native local operation did not complete synchronously"))
    }

    fn check(file: &File, directory: bool) -> Result<(), LocalError> {
        if unsafe { GetFileType(file.as_raw_handle() as _) } != FILE_TYPE_DISK {
            return Err(LocalError::Refused("not a disk file"));
        }
        let mut tag = FILE_ATTRIBUTE_TAG_INFO::default();
        if unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle() as _,
                FileAttributeTagInfo,
                (&mut tag as *mut FILE_ATTRIBUTE_TAG_INFO).cast(),
                size_of::<FILE_ATTRIBUTE_TAG_INFO>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error().into());
        }
        let refused = FILE_ATTRIBUTE_REPARSE_POINT
            | FILE_ATTRIBUTE_OFFLINE
            | FILE_ATTRIBUTE_RECALL_ON_OPEN
            | FILE_ATTRIBUTE_RECALL_ON_DATA_ACCESS;
        if tag.FileAttributes & refused != 0 || tag.ReparseTag != 0 {
            return Err(LocalError::Refused("reparse and cloud-backed paths are not supported"));
        }
        let meta = file.metadata()?;
        if if directory { !meta.is_dir() } else { !meta.is_file() } {
            return Err(LocalError::Refused("not a regular local file or directory"));
        }
        Ok(())
    }

    pub(super) fn identity(file: &File) -> Result<(u64, [u8; 16]), LocalError> {
        let mut info = FILE_ID_INFO::default();
        if unsafe {
            GetFileInformationByHandleEx(
                file.as_raw_handle() as _,
                FileIdInfo,
                (&mut info as *mut FILE_ID_INFO).cast(),
                size_of::<FILE_ID_INFO>() as u32,
            )
        } == 0
        {
            return Err(io::Error::last_os_error().into());
        }
        Ok((info.VolumeSerialNumber, info.FileId.Identifier))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A source's relative and rooted targets. Its absolute ones (`c:/else/next.md`) no longer resolve under it:
    /// `an_absolute_link_opens_only_inside_an_open_folder_from_any_source`.
    #[test]
    fn relative_and_rooted_paths_normalize_lexically() {
        let base = r"C:\project\docs\source.md";
        for (target, expected) in [
            ("./next.md", r"C:\project\docs\next.md"),
            ("../other.md", r"C:\project\other.md"),
            (r"nested\..\next.md", r"C:\project\docs\next.md"),
            ("/root.md", r"C:\root.md"),
            ("folder/a b.md", r"C:\project\docs\folder\a b.md"),
        ] {
            assert_eq!(normalize(base, b'C', target).unwrap(), expected, "{target}");
        }
    }

    #[test]
    fn network_device_other_drive_and_ambiguous_paths_are_refused() {
        for target in [
            r"\\host\share\x.md",
            "//host/share/x.md",
            r"\/host\share\x.md",
            r"\\?\C:\x.md",
            r"\\.\pipe\x",
            r"\??\C:\x",
            "file:///C:/x.md",
            "smb:host/x",
            "D:/x.md",
            "C:x.md",
            "next.md:stream",
            "dir./x.md",
            "dir /x.md",
            "NUL.md",
            "COM1.txt",
            "con .md",
            "a\0b",
            "../../../../x.md",
            "",
            "a?b.md",
            "a*b.md",
        ] {
            assert!(normalize(r"C:\project\source.md", b'C', target).is_err(), "accepted {target:?}");
        }
    }

    #[test]
    fn path_and_component_work_is_bounded() {
        assert!(normalize(r"C:\source.md", b'C', &"x".repeat(256)).is_err());
        assert!(normalize(r"C:\source.md", b'C', &"a/".repeat(MAX_UNITS)).is_err());
        assert!(normalize(r"C:\source.md", b'C', &"語".repeat(MAX_UNITS + 1)).is_err());
    }

    #[cfg(not(windows))]
    #[test]
    fn unsupported_platform_does_not_claim_local_file_support() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("src/local.rs");
        let file = File::open(&path).unwrap();
        assert!(matches!(LocalRoute::capture(&path, &file), Err(LocalError::Refused(_))));
        let words = "local file links are not supported on this platform";
        let tool = folder::Folder::open_path(&[], path.to_str().unwrap());
        assert!(matches!(tool, Err(crate::doc::DocError::Refused(why)) if why == words));
    }

    #[cfg(windows)]
    mod windows {
        use super::*;
        use std::fs;
        use std::sync::atomic::{AtomicU64, Ordering};

        struct Scratch(PathBuf);

        impl Scratch {
            fn new() -> Self {
                static NEXT: AtomicU64 = AtomicU64::new(0);
                let path = std::env::temp_dir().join(format!(
                    "typose-local-{}-{}",
                    std::process::id(),
                    NEXT.fetch_add(1, Ordering::Relaxed)
                ));
                fs::create_dir(&path).unwrap();
                Self(path)
            }

            fn source(&self) -> (PathBuf, File, LocalRoute) {
                let path = self.0.join("source.md");
                fs::write(&path, "source").unwrap();
                let file = File::open(&path).unwrap();
                let route = LocalRoute::capture(&path, &file).unwrap();
                (path, file, route)
            }
        }

        impl Drop for Scratch {
            fn drop(&mut self) {
                fs::remove_dir_all(&self.0).unwrap();
            }
        }

        fn read(file: File) -> String {
            use std::io::Read;
            let mut file = file;
            let mut text = String::new();
            file.read_to_string(&mut text).unwrap();
            text
        }

        /// Sets an owned local reparse point by handle. No target path is opened by this helper.
        fn set_reparse(path: &Path, directory: bool, data: &[u8]) {
            use std::os::windows::fs::OpenOptionsExt;
            use std::os::windows::io::AsRawHandle;
            use windows_sys::Win32::Storage::FileSystem::{FILE_FLAG_BACKUP_SEMANTICS, FILE_FLAG_OPEN_REPARSE_POINT};
            use windows_sys::Win32::System::IO::DeviceIoControl;
            use windows_sys::Win32::System::Ioctl::FSCTL_SET_REPARSE_POINT;
            let flags = FILE_FLAG_OPEN_REPARSE_POINT | if directory { FILE_FLAG_BACKUP_SEMANTICS } else { 0 };
            let file = fs::OpenOptions::new().write(true).custom_flags(flags).open(path).unwrap();
            let mut returned = 0;
            let ok = unsafe {
                DeviceIoControl(
                    file.as_raw_handle() as _,
                    FSCTL_SET_REPARSE_POINT,
                    data.as_ptr().cast(),
                    data.len() as u32,
                    std::ptr::null_mut(),
                    0,
                    &mut returned,
                    std::ptr::null_mut(),
                )
            };
            assert_ne!(ok, 0, "{}", io::Error::last_os_error());
        }

        fn junction(path: &Path, target: &Path) {
            fs::create_dir(path).unwrap();
            let target = format!(r"\??\{}", target.display());
            let subst: Vec<u16> = target.encode_utf16().collect();
            let names: Vec<u16> = subst.iter().copied().chain([0, 0]).collect();
            let mut data = Vec::new();
            data.extend(0xA000_0003u32.to_le_bytes());
            data.extend(((8 + 2 * names.len()) as u16).to_le_bytes());
            data.extend(0u16.to_le_bytes());
            data.extend(0u16.to_le_bytes());
            data.extend(((2 * subst.len()) as u16).to_le_bytes());
            data.extend(((2 * subst.len() + 2) as u16).to_le_bytes());
            data.extend(0u16.to_le_bytes());
            data.extend(names.iter().flat_map(|u| u.to_le_bytes()));
            set_reparse(path, true, &data);
        }

        fn trace() -> Vec<String> {
            native::OPENS.with(|opens| std::mem::take(&mut *opens.borrow_mut()))
        }

        #[test]
        fn folder_enumeration_is_paged_lazy_and_ids_never_retarget() {
            let scratch = Scratch::new();
            fs::create_dir(scratch.0.join("nested")).unwrap();
            fs::write(scratch.0.join("nested/deep.txt"), "not scanned").unwrap();
            for n in 0..270 {
                fs::write(scratch.0.join(format!("row-{n}.csv")), "a,b\n").unwrap();
            }
            fs::write(scratch.0.join(".hidden.txt"), "hidden").unwrap();
            fs::write(scratch.0.join("opaque.exe"), "binary extension").unwrap();
            let folder = folder::Folder::capture(&scratch.0, "1").unwrap();
            let mut entries = Vec::new();
            let mut cursor = None;
            loop {
                let page = folder.list(0, cursor, false, &|| false).unwrap();
                assert!(page.entries.len() <= folder::PAGE_ITEMS);
                entries.extend(page.entries);
                cursor = page.cursor;
                if cursor.is_none() {
                    break;
                }
            }
            assert_eq!(entries.len(), 272);
            assert!(!entries.iter().any(|e| e.name == "deep.txt" || e.name == ".hidden.txt"));
            assert_eq!(entries.iter().find(|e| e.name == "opaque.exe").unwrap().kind, "unsupported");
            let id = entries.iter().find(|e| e.name == "row-0.csv").unwrap().id;
            let csv = folder.open(id).unwrap();
            assert!(csv.document().local_only());
            drop(csv);
            let again = folder.list(0, None, false, &|| false).unwrap();
            let mut found = again.entries;
            let mut c = again.cursor;
            while !found.iter().any(|e| e.name == "row-0.csv") && c.is_some() {
                let p = folder.list(0, c, false, &|| false).unwrap();
                found.extend(p.entries);
                c = p.cursor;
            }
            assert_eq!(found.iter().find(|e| e.name == "row-0.csv").unwrap().id, id);
            fs::rename(scratch.0.join("row-0.csv"), scratch.0.join("old.csv")).unwrap();
            fs::write(scratch.0.join("row-0.csv"), "replacement").unwrap();
            assert!(folder.open(id).is_err());
            let mut cursor = None;
            let mut new_id = None;
            loop {
                let p = folder.list(0, cursor, false, &|| false).unwrap();
                new_id = new_id.or_else(|| p.entries.iter().find(|e| e.name == "row-0.csv").map(|e| e.id));
                cursor = p.cursor;
                if cursor.is_none() {
                    break;
                }
            }
            assert_ne!(new_id, Some(id));
            assert!(folder.open(id).is_err());
        }

        /// A page's names, in name order: the test does not rely on the file system's.
        fn names(page: &folder::Page) -> Vec<&str> {
            let mut names: Vec<&str> = page.entries.iter().map(|e| e.name.as_str()).collect();
            names.sort();
            names
        }

        #[test]
        fn a_name_that_is_not_unicode_is_skipped_and_counted_and_the_listing_ends() {
            use std::os::windows::ffi::OsStringExt;
            let scratch = Scratch::new();
            fs::write(scratch.0.join("a.txt"), "a").unwrap();
            let name = std::ffi::OsString::from_wide(&[0x6d, 0xd800, 0x2e, 0x74, 0x78, 0x74]); // "m", a lone high surrogate, ".txt"
            fs::write(scratch.0.join(name), "m").unwrap();
            fs::write(scratch.0.join("z.txt"), "z").unwrap();
            let folder = folder::Folder::capture(&scratch.0, "1").unwrap();
            // The second listing restarts the scan over the same record.
            for _ in 0..2 {
                let page = folder.list(0, None, false, &|| false).unwrap();
                assert_eq!(names(&page), ["a.txt", "z.txt"]);
                assert_eq!(page.skipped, 1);
                assert!(page.cursor.is_none());
            }
        }

        #[test]
        fn a_folder_of_names_that_are_not_unicode_is_skipped_512_records_a_page() {
            use std::os::windows::ffi::OsStringExt;
            let scratch = Scratch::new();
            for n in 0..600u16 {
                let name = std::ffi::OsString::from_wide(&[0xd800, 0x41 + n / 26, 0x41 + n % 26]);
                fs::write(scratch.0.join(name), "").unwrap();
            }
            let folder = folder::Folder::capture(&scratch.0, "1").unwrap();
            let first = folder.list(0, None, false, &|| false).unwrap();
            assert!(first.entries.is_empty() && first.cursor.is_some() && (510..=512).contains(&first.skipped));
            let rest = folder.list(0, first.cursor, false, &|| false).unwrap();
            assert!(rest.entries.is_empty() && rest.cursor.is_none());
            assert_eq!(first.skipped + rest.skipped, 600);
        }

        /// A `\\?\` path writes names Win32 would trim or route to a device. NTFS refuses every name `bounded` refuses.
        #[test]
        fn a_name_component_refuses_is_counted_and_the_rest_of_the_page_is_intact() {
            let scratch = Scratch::new();
            let verbatim = fs::canonicalize(&scratch.0).unwrap();
            for name in ["a.txt", "aux.txt", "trailing.", "trailing ", ".hidden.txt", "z.txt"] {
                fs::write(verbatim.join(name), name).unwrap();
            }
            let folder = folder::Folder::capture(&scratch.0, "1").unwrap();
            // A name hidden while hidden files are off is not counted.
            for (hidden, shown) in [(false, &["a.txt", "z.txt"][..]), (true, &[".hidden.txt", "a.txt", "z.txt"][..])] {
                let page = folder.list(0, None, hidden, &|| false).unwrap();
                assert_eq!(names(&page), shown);
                assert_eq!(page.skipped, 3);
                assert!(page.cursor.is_none());
            }
        }

        #[test]
        fn folder_remove_retains_derived_and_manual_reload_scope_without_widening() {
            use crate::doc::Document;
            use crate::raw::Raw;
            let scratch = Scratch::new();
            let path = scratch.0.join("source.md");
            fs::write(&path, "source").unwrap();
            fs::write(scratch.0.join("next.txt"), "next").unwrap();
            let folder = folder::Folder::capture(&scratch.0, "1").unwrap();
            let page = folder.list(0, None, false, &|| false).unwrap();
            let source_id = page.entries.iter().find(|e| e.name == "source.md").unwrap().id;
            let derived = folder.open(source_id).unwrap();
            let saved = derived.document().saved_route(1).unwrap();
            let mut manual = Document::open(&path).unwrap();
            assert!(manual.bind_folder(&folder).unwrap());
            assert!(!manual.local_only());
            assert!(folder.close());
            assert!(!folder.close());
            assert!(matches!(folder.list(0, None, false, &|| false), Err(crate::doc::DocError::Cancelled)));
            assert!(folder.open(source_id).is_err());
            manual.reload().unwrap();
            assert!(!manual.local_only());
            assert_eq!(manual.folder_scope().unwrap().0, "1");
            assert_eq!(manual.local_path(2, "/next.txt", &[]).unwrap().path(), scratch.0.join("next.txt"));
            assert!(manual.local_path(2, "../outside.txt", &[]).is_err());
            assert!(manual.local_path(2, "/../outside.txt", &[]).is_err());
            let reopened = Raw::open_saved(&saved).unwrap();
            assert!(reopened.document().local_only());
            assert_eq!(reopened.document().folder_scope().unwrap().0, "1");
            assert!(reopened.document().local_path(1, "../../outside.txt", &[]).is_err());
        }

        /// What `Folder::open_path` opened: its scope's root and its text, local-only; or its refusal's words.
        fn tool(roots: &[&folder::Folder], path: &str) -> Result<(String, String), String> {
            match folder::Folder::open_path(roots, path) {
                Ok(raw) => {
                    let doc = raw.document();
                    assert!(doc.local_only());
                    let text = String::from_utf8(doc.store().read(0, doc.len()).unwrap()).unwrap();
                    Ok((doc.folder_scope().map_or(String::new(), |scope| scope.0.to_owned()), text))
                }
                Err(crate::doc::DocError::Refused(why)) => Err(why),
                Err(other) => Err(format!("{other:?}")),
            }
        }

        #[test]
        fn a_tool_call_path_opens_only_through_the_longest_open_root_it_lies_in() {
            let scratch = Scratch::new();
            let outside = Scratch::new();
            fs::create_dir(scratch.0.join("inner")).unwrap();
            fs::write(scratch.0.join("top.md"), "top").unwrap();
            fs::write(scratch.0.join("inner").join("deep.txt"), "deep").unwrap();
            fs::write(scratch.0.join("a%20b.md"), "literal").unwrap();
            fs::write(scratch.0.join("a b.md"), "decoded").unwrap();
            fs::write(outside.0.join("away.md"), "away").unwrap();
            let path = |p: PathBuf| p.to_str().unwrap().to_owned();
            let (top, deep, away) = (
                path(scratch.0.join("top.md")),
                path(scratch.0.join(r"inner\deep.txt")),
                path(outside.0.join("away.md")),
            );
            let none = Err("Not inside an open folder · add its folder to open it".to_owned());
            // A transcript open before any root: the roots open at the click decide, so one added later counts.
            fs::write(scratch.0.join("session.jsonl"), "{}\n").unwrap();
            let _source = crate::raw::Raw::open(&scratch.0.join("session.jsonl")).unwrap();
            assert_eq!(tool(&[], &top), none);
            let outer = folder::Folder::capture(&scratch.0, "1").unwrap();
            assert_eq!(tool(&[&outer], &top), Ok(("1".into(), "top".into())));
            assert_eq!(tool(&[&outer], &deep), Ok(("1".into(), "deep".into())));
            let inner = folder::Folder::capture(&scratch.0.join("inner"), "2").unwrap();
            assert_eq!(tool(&[&outer, &inner], &deep), Ok(("2".into(), "deep".into())));
            assert_eq!(tool(&[&inner, &outer], &deep), Ok(("2".into(), "deep".into())));
            assert_eq!(tool(&[&inner, &outer], &top), Ok(("1".into(), "top".into())));
            assert_eq!(tool(&[&outer], &top.to_ascii_uppercase()), Ok(("1".into(), "top".into())));
            assert_eq!(tool(&[&outer], &path(scratch.0.join("a%20b.md"))), Ok(("1".into(), "literal".into())));
            assert_eq!(tool(&[&outer, &inner], &away), none);
            assert!(outer.close());
            assert_eq!(tool(&[&outer, &inner], &top), none);
        }

        #[test]
        fn a_tool_call_path_is_refused_as_written_and_walked_from_its_root() {
            let scratch = Scratch::new();
            let outside = Scratch::new();
            fs::create_dir(scratch.0.join("sub")).unwrap();
            fs::create_dir(scratch.0.join("dir.md")).unwrap();
            fs::write(scratch.0.join("a.md"), "a").unwrap();
            fs::write(scratch.0.join("tool.exe"), "not a program").unwrap();
            fs::write(outside.0.join("secret.md"), "must not read").unwrap();
            let link = scratch.0.join("link");
            junction(&link, &outside.0);
            let root = folder::Folder::capture(&scratch.0, "1").unwrap();
            let at = |name: &str| format!(r"{}\{name}", scratch.0.display());
            trace();
            for (path, words) in [
                (at(r"sub\..\a.md"), "ambiguous or unsupported local path component"),
                (at("a.md:12"), "ambiguous or unsupported local path component"),
                (r"~\a.md".to_owned(), "an absolute local drive path is required"),
                ("/tmp/a.md".to_owned(), "an absolute local drive path is required"),
                (r"\\host\share\a.md".to_owned(), "network and device paths are not supported"),
                (r"\\.\pipe\a.md".to_owned(), "network and device paths are not supported"),
                (at("tool.exe"), "choose a supported text file"),
                (at(r"a.md\"), "choose a supported text file"),
            ] {
                assert_eq!(tool(&[&root], &path), Err(words.to_owned()), "{path}");
            }
            assert!(trace().is_empty(), "a refusal as written walks nothing");
            assert_eq!(
                tool(&[&root], &at(r"link\secret.md")),
                Err("reparse and cloud-backed paths are not supported".into())
            );
            assert_eq!(trace().last().map(String::as_str), Some("link"));
            assert!(tool(&[&root], &at("dir.md")).is_err());
            assert_eq!(tool(&[&root], &at("a.md")), Ok(("1".into(), "a".into())));
            root.close();
            fs::remove_dir(link).unwrap();
        }

        /// A file's 8.3 alias, as `GetShortPathNameW` reads it; `None` where the volume made it none.
        fn alias(path: &Path) -> Option<String> {
            use std::os::windows::ffi::OsStrExt;
            use windows_sys::Win32::Storage::FileSystem::GetShortPathNameW;
            let wide: Vec<u16> = path.as_os_str().encode_wide().chain([0]).collect();
            let mut short = vec![0u16; MAX_UNITS + 1];
            let n = unsafe { GetShortPathNameW(wide.as_ptr(), short.as_mut_ptr(), short.len() as u32) } as usize;
            assert!(n > 0 && n < short.len(), "{}", io::Error::last_os_error());
            let name = String::from_utf16(&short[..n]).unwrap().rsplit('\\').next().unwrap().to_owned();
            (name != path.file_name().unwrap().to_str().unwrap()).then_some(name)
        }

        #[test]
        fn a_name_written_as_an_alias_opens_only_a_file_whose_own_name_the_route_opens() {
            let scratch = Scratch::new();
            let names = ["data.sqlite", "report.txt_old", "abcdef.txtxx", "long notes file.md", "holiday picture.png"];
            for name in names {
                fs::write(scratch.0.join(name), name).unwrap();
            }
            fs::write(scratch.0.join("source.md"), "source").unwrap();
            let Some(aliases) = names.map(|name| alias(&scratch.0.join(name))).into_iter().collect::<Option<Vec<_>>>()
            else {
                use std::io::Write;
                // Not `eprintln!`: the test harness keeps a passing test's output to itself.
                writeln!(io::stderr(), "alias cases not run: the volume of {} makes no 8.3 names", scratch.0.display())
                    .unwrap();
                return;
            };
            let root = folder::Folder::capture(&scratch.0, "1").unwrap();
            let source = crate::doc::Document::open(&scratch.0.join("source.md")).unwrap();
            let at = |name: &str| format!(r"{}\{name}", scratch.0.display());
            // Each alias (`DATA~1.SQL`, `REPORT~1.TXT`, `ABCDEF~1.TXT` where names are made the usual way) passes the
            // tool call's check as written, so the walk reaches it; the file it opens has an own name of a type it
            // doesn't open.
            for alias in &aliases[..3] {
                trace();
                assert_eq!(tool(&[&root], &at(alias)), Err("choose a supported text file".into()), "{alias}");
                assert_eq!(trace().last(), Some(alias), "the walk opened {alias}");
            }
            // The two `.TXT` aliases pass a link's check as written too.
            for alias in &aliases[1..3] {
                trace();
                let words = "local links open only supported text files";
                let link = source.open_local(1, alias, &[]);
                assert!(matches!(link, Err(crate::doc::DocError::Refused(why)) if why == words), "{alias}");
                assert_eq!(trace().last(), Some(alias), "the walk opened {alias}");
            }
            // `LONGNO~1.MD` opens its Markdown file through both routes. An image's route asks for no name, and
            // `HOLIDA~1.PNG` opens.
            let long = &aliases[3];
            assert_eq!(tool(&[&root], &at(long)), Ok(("1".into(), names[3].into())), "{long}");
            let opened = source.open_local(1, long, &[]).unwrap();
            assert_eq!(opened.store().read(0, opened.len()).unwrap(), names[3].as_bytes());
            asked();
            assert!(source.link_path(1, &aliases[4], &[]).unwrap().open().is_ok(), "{}", aliases[4]);
            assert_eq!(asked(), 0);
            root.close();
        }

        /// How many times a handle was asked for its own name on this thread since the last call.
        fn asked() -> u32 {
            native::NAMED.replace(0)
        }

        #[test]
        fn a_name_holding_a_tilde_has_its_file_asked_its_own_name_and_a_plain_name_never() {
            let scratch = Scratch::new();
            fs::write(scratch.0.join("Är~ger.md"), "umlaut").unwrap();
            fs::write(scratch.0.join("Notes.TXT"), "notes").unwrap();
            fs::write(scratch.0.join("source.md"), "source").unwrap();
            let root = folder::Folder::capture(&scratch.0, "1").unwrap();
            let source = crate::doc::Document::open(&scratch.0.join("source.md")).unwrap();
            // A name holding `~`, in any case, has the file's own name asked for, through either route, and opens it; a
            // plain name is never asked.
            for (written, text, ask) in
                [("är~ger.md", "umlaut", true), ("ÄR~GER.MD", "umlaut", true), ("notes.txt", "notes", false)]
            {
                let path = format!(r"{}\{written}", scratch.0.display());
                asked();
                assert_eq!(tool(&[&root], &path), Ok(("1".into(), text.into())), "{written}");
                assert_eq!(asked() > 0, ask, "{written}");
                let opened = source.open_local(1, written, &[]).unwrap();
                assert_eq!(asked() > 0, ask, "{written}");
                assert_eq!(String::from_utf8(opened.store().read(0, opened.len()).unwrap()).unwrap(), text);
            }
            root.close();
        }

        #[test]
        fn each_name_of_a_hard_linked_file_opens() {
            let scratch = Scratch::new();
            fs::write(scratch.0.join("first~a.md"), "linked").unwrap();
            fs::hard_link(scratch.0.join("first~a.md"), scratch.0.join("second~a.md")).unwrap();
            let root = folder::Folder::capture(&scratch.0, "1").unwrap();
            for name in ["first~a.md", "second~a.md"] {
                asked();
                let path = format!(r"{}\{name}", scratch.0.display());
                assert_eq!(tool(&[&root], &path), Ok(("1".into(), "linked".into())), "{name}");
                assert!(asked() > 0, "{name}");
            }
            root.close();
        }

        /// What a Markdown link from `source` to `target` opened, with `roots` open at the click: its scope's root (empty
        /// for none) and its text, local-only; or its refusal's words.
        fn link(
            source: &crate::doc::Document,
            target: &str,
            roots: &[&folder::Folder],
        ) -> Result<(String, String), String> {
            match source.open_local(1, target, roots) {
                Ok(doc) => {
                    assert!(doc.local_only());
                    let text = String::from_utf8(doc.store().read(0, doc.len()).unwrap()).unwrap();
                    Ok((doc.folder_scope().map_or(String::new(), |scope| scope.0.to_owned()), text))
                }
                Err(crate::doc::DocError::Refused(why)) => Err(why),
                Err(other) => Err(format!("{other:?}")),
            }
        }

        /// POSIX capability spec §3.9, decided for every OS: an absolute path in a link opens only inside a folder open
        /// at the click, the longest that holds it, scoped to it, from a file opened by itself and from a file in a
        /// folder alike; a file in a folder reaches another open folder too. Relative targets keep the source's route
        /// within its reach (`a_file_opened_by_itself_reaches_its_own_folder_and_below_by_relative_path`).
        #[test]
        fn an_absolute_link_opens_only_inside_an_open_folder_from_any_source() {
            let scratch = Scratch::new();
            for dir in ["manual", "a", r"a\inner", "b", "away"] {
                fs::create_dir(scratch.0.join(dir)).unwrap();
            }
            for (name, text) in [
                (r"manual\source.md", "manual"),
                (r"a\source.md", "in a"),
                (r"a\top.md", "top"),
                (r"a\inner\deep.txt", "deep"),
                (r"b\other.md", "other"),
                (r"away\away.md", "away"),
            ] {
                fs::write(scratch.0.join(name), text).unwrap();
            }
            // As the host passes a `file:///X:/…` link's path.
            let at = |name: &str| format!("{}/{name}", scratch.0.display()).replace('\\', "/");
            let none = Err("Not inside an open folder · add its folder to open it".to_owned());
            let manual = crate::doc::Document::open(&scratch.0.join(r"manual\source.md")).unwrap();
            // A file opened by itself: an absolute path once named any file on its drive. Inside no folder it is refused
            // before any walk.
            trace();
            assert_eq!(link(&manual, "c:/else/next.md", &[]), none);
            assert_eq!(link(&manual, &at("b/other.md"), &[]), none);
            assert!(trace().is_empty(), "a path inside no open folder walks nothing");
            assert_eq!(link(&manual, "../b/other.md", &[]), none);
            let a = folder::Folder::capture(&scratch.0.join("a"), "1").unwrap();
            let inner = folder::Folder::capture(&scratch.0.join(r"a\inner"), "2").unwrap();
            let b = folder::Folder::capture(&scratch.0.join("b"), "3").unwrap();
            let all = [&a, &inner, &b];
            // Its absolute targets, and its relative ones outside its own folder, open through the longest folder they
            // lie in, whatever the folders' order.
            assert_eq!(link(&manual, "../b/other.md", &all), Ok(("3".into(), "other".into())));
            assert_eq!(link(&manual, &at("b/other.md"), &all), Ok(("3".into(), "other".into())));
            assert_eq!(link(&manual, &at("a/top.md"), &all), Ok(("1".into(), "top".into())));
            assert_eq!(link(&manual, &at("a/inner/deep.txt"), &all), Ok(("2".into(), "deep".into())));
            assert_eq!(link(&manual, &at("a/inner/deep.txt"), &[&inner, &a]), Ok(("2".into(), "deep".into())));
            assert_eq!(link(&manual, &at("away/away.md"), &all), none);
            // A file in a folder: another open folder, a nested one, and none outside every open folder.
            let page = a.list(0, None, false, &|| false).unwrap();
            let entry = a.open(page.entries.iter().find(|e| e.name == "source.md").unwrap().id).unwrap();
            let in_a = entry.document();
            assert_eq!(link(in_a, &at("b/other.md"), &all), Ok(("3".into(), "other".into())));
            assert_eq!(link(in_a, &at("a/inner/deep.txt"), &all), Ok(("2".into(), "deep".into())));
            assert_eq!(link(in_a, &at("away/away.md"), &all), none);
            assert_eq!(link(in_a, &at("b/other.md"), &[&a, &inner]), none);
            // A folder removed before the click counts no more: the longest still open holds the path, or none does.
            assert!(inner.close());
            assert_eq!(link(&manual, &at("a/inner/deep.txt"), &all), Ok(("1".into(), "deep".into())));
            assert!(a.close());
            assert_eq!(link(in_a, &at("a/top.md"), &all), none);
            // A relative target still reaches the source's own folder, which its route holds.
            assert_eq!(link(in_a, "top.md", &all), Ok(("1".into(), "top".into())));
            b.close();
        }

        /// A file opened by itself reaches, by relative path, its own folder and below. Beyond it, a relative target is
        /// judged as an absolute one is: it opens only inside an open folder. Links, images and the hand-off sheet's
        /// path take that one route (`LocalRoute::resolve`).
        #[test]
        fn a_file_opened_by_itself_reaches_its_own_folder_and_below_by_relative_path() {
            let scratch = Scratch::new();
            for dir in ["docs", r"docs\sub", "docs2"] {
                fs::create_dir(scratch.0.join(dir)).unwrap();
            }
            for (name, text) in [
                (r"docs\a.md", "a"),
                (r"docs\b.md", "b"),
                (r"docs\sub\c.md", "c"),
                ("README.md", "readme"),
                ("x.md", "x"),
                ("x.png", "image"),
                (r"docs2\x.md", "docs2"),
            ] {
                fs::write(scratch.0.join(name), text).unwrap();
            }
            let none = "Not inside an open folder · add its folder to open it";
            let a = crate::doc::Document::open(&scratch.0.join(r"docs\a.md")).unwrap();
            for (target, text) in [("b.md", "b"), ("sub/c.md", "c"), ("sub/../b.md", "b"), ("../DOCS/sub/c.md", "c")] {
                assert_eq!(link(&a, target, &[]), Ok((String::new(), text.into())), "{target}");
            }
            // Beyond its folder, inside no open folder, refused before any walk: a sibling whose name starts with the
            // folder's, in any case, too.
            trace();
            for target in ["../README.md", "sub/../../x.md", "../docs2/x.md", "../DOCS2/x.md"] {
                assert_eq!(link(&a, target, &[]), Err(none.to_owned()), "{target}");
            }
            let cancel = std::sync::atomic::AtomicBool::new(false);
            let image = crate::image_resource::prepare(&a, 1, "../x.png", &[], &cancel);
            assert!(matches!(image, Err(crate::doc::DocError::Refused(why)) if why == none));
            let handoff = a.link_path(1, "../README.md", &[]);
            assert!(matches!(handoff, Err(crate::doc::DocError::Refused(why)) if why == none));
            assert!(trace().is_empty(), "a path beyond the folder, inside no open folder, walks nothing");
            // The folder above, open: those targets open through it, scoped to it. Its own folder keeps its route.
            let root = folder::Folder::capture(&scratch.0, "1").unwrap();
            assert_eq!(link(&a, "../README.md", &[&root]), Ok(("1".into(), "readme".into())));
            assert_eq!(link(&a, "sub/../../x.md", &[&root]), Ok(("1".into(), "x".into())));
            assert_eq!(link(&a, "b.md", &[&root]), Ok((String::new(), "b".into())));
            root.close();
            // Opened by its folder's name in another case: the same folder.
            let upper = crate::doc::Document::open(&scratch.0.join(r"DOCS\a.md")).unwrap();
            assert_eq!(link(&upper, "../docs/b.md", &[]), Ok((String::new(), "b".into())));
            assert_eq!(link(&upper, "../docs2/x.md", &[]), Err(none.to_owned()));
        }

        /// A document opened through a link keeps the first file's folder as its reach, however many links follow.
        #[test]
        fn a_document_opened_through_a_link_keeps_the_first_files_folder() {
            let scratch = Scratch::new();
            for dir in ["docs", r"docs\sub"] {
                fs::create_dir(scratch.0.join(dir)).unwrap();
            }
            for (name, text) in [(r"docs\a.md", "a"), (r"docs\sub\b.md", "b"), (r"docs\c.md", "c"), ("d.md", "d")] {
                fs::write(scratch.0.join(name), text).unwrap();
            }
            let none = Err("Not inside an open folder · add its folder to open it".to_owned());
            let a = crate::doc::Document::open(&scratch.0.join(r"docs\a.md")).unwrap();
            let b = a.open_local(1, "sub/b.md", &[]).unwrap();
            assert_eq!(link(&b, "../c.md", &[]), Ok((String::new(), "c".into())));
            assert_eq!(link(&b, "../../d.md", &[]), none);
            let c = b.open_local(1, "../c.md", &[]).unwrap();
            assert_eq!(link(&c, "../d.md", &[]), none);
        }

        /// A file at a drive's root keeps the drive as its reach.
        #[test]
        fn a_files_own_folder_is_its_parent_or_its_drives_root() {
            assert_eq!(own_folder(r"C:\docs\a.md"), r"C:\docs");
            assert_eq!(own_folder(r"C:\a.md"), r"C:\");
            assert!(relative_to(own_folder(r"C:\a.md"), r"C:\any\folder\x.md").is_ok());
        }

        /// A link's type rule through an absolute path's route: a written name holding `~` has the file it reaches asked
        /// its own name, which must be a type a link opens too; a plain name is never asked.
        #[test]
        fn an_absolute_link_written_with_a_tilde_opens_only_a_file_whose_own_name_a_link_opens() {
            let scratch = Scratch::new();
            for name in ["Är~ger.md", "notes.txt", "report.txt_old", "long notes file.md", "source.md"] {
                fs::write(scratch.0.join(name), name).unwrap();
            }
            let root = folder::Folder::capture(&scratch.0, "1").unwrap();
            let source = crate::doc::Document::open(&scratch.0.join("source.md")).unwrap();
            let at = |name: &str| format!("{}/{name}", scratch.0.display()).replace('\\', "/");
            for (written, own, ask) in [("är~ger.md", "Är~ger.md", true), ("NOTES.txt", "notes.txt", false)] {
                asked();
                assert_eq!(link(&source, &at(written), &[&root]), Ok(("1".into(), own.into())), "{written}");
                assert_eq!(asked() > 0, ask, "{written}");
            }
            // `REPORT~1.TXT` passes the rule as written, and the walk reaches it; its file's own name doesn't.
            let (Some(report), Some(long)) =
                (alias(&scratch.0.join("report.txt_old")), alias(&scratch.0.join("long notes file.md")))
            else {
                use std::io::Write;
                writeln!(io::stderr(), "alias cases not run: the volume of {} makes no 8.3 names", scratch.0.display())
                    .unwrap();
                root.close();
                return;
            };
            trace();
            let words = "local links open only supported text files";
            assert_eq!(link(&source, &at(&report), &[&root]), Err(words.into()), "{report}");
            assert_eq!(trace().last(), Some(&report), "the walk opened {report}");
            assert_eq!(link(&source, &at(&long), &[&root]), Ok(("1".into(), "long notes file.md".into())), "{long}");
            root.close();
        }

        /// A link's or an image's absolute path through an open folder is refused as any route is: a device name, a
        /// share, another drive, a drive's root, the open folder itself, a reparse point and a folder. An image's read
        /// (`link_path`, then its open) has no type rule, so its refusal is the route's own.
        #[test]
        fn an_absolute_link_or_image_path_refuses_devices_shares_other_drives_reparse_points_and_folders() {
            let scratch = Scratch::new();
            let outside = Scratch::new();
            fs::create_dir(scratch.0.join("dir.md")).unwrap();
            fs::write(scratch.0.join("source.md"), "source").unwrap();
            fs::write(outside.0.join("secret.md"), "must not read").unwrap();
            let junction_path = scratch.0.join("link");
            junction(&junction_path, &outside.0);
            let root = folder::Folder::capture(&scratch.0, "1").unwrap();
            let source = crate::doc::Document::open(&scratch.0.join("source.md")).unwrap();
            let at = |name: &str| format!("{}/{name}", scratch.0.display()).replace('\\', "/");
            let image = |target: &str| match source.link_path(1, target, &[&root]) {
                Ok(route) => route.open().map(drop).map_err(|error| match error {
                    LocalError::Refused(why) => why.to_owned(),
                    other => format!("{other:?}"),
                }),
                Err(crate::doc::DocError::Refused(why)) => Err(why),
                Err(other) => Err(format!("{other:?}")),
            };
            let drive = scratch.0.to_str().unwrap().as_bytes()[0].to_ascii_uppercase();
            let none = "Not inside an open folder · add its folder to open it";
            trace();
            for (target, words) in [
                (at("CON.md"), "device names are not supported"),
                ("//host/share/a.md".to_owned(), "network and device paths are not supported"),
                (format!("{}:/other.md", if drive == b'Z' { 'Y' } else { 'Z' }), none),
                (format!("{}:/", drive as char), "a local file is required"),
                (at(""), none),
            ] {
                assert_eq!(link(&source, &target, &[&root]), Err(words.to_owned()), "{target}");
                assert_eq!(image(&target), Err(words.to_owned()), "{target}");
            }
            assert!(trace().is_empty(), "a refusal as written walks nothing");
            let reparse = "reparse and cloud-backed paths are not supported";
            assert_eq!(link(&source, &at("link/secret.md"), &[&root]), Err(reparse.into()));
            assert_eq!(trace().last().map(String::as_str), Some("link"));
            assert_eq!(image(&at("link/secret.md")), Err(reparse.into()));
            assert!(link(&source, &at("dir.md"), &[&root]).is_err());
            assert!(image(&at("dir.md")).is_err());
            root.close();
            fs::remove_dir(junction_path).unwrap();
        }

        #[test]
        fn folder_refuses_reparse_and_cancelled_listing_releases_cursor() {
            let scratch = Scratch::new();
            let outside = Scratch::new();
            fs::write(outside.0.join("secret.txt"), "must not read").unwrap();
            let link = scratch.0.join("link");
            junction(&link, &outside.0);
            let folder = folder::Folder::capture(&scratch.0, "1").unwrap();
            assert!(matches!(folder.list(0, None, false, &|| true), Err(crate::doc::DocError::Cancelled)));
            let page = folder.list(0, None, false, &|| false).unwrap();
            let entry = page.entries.iter().find(|e| e.name == "link").unwrap();
            assert_eq!(entry.kind, "unsupported");
            assert!(folder.open(entry.id).is_err());
            assert!(folder.list(entry.id, None, false, &|| false).is_err());
            folder.close();
            fs::remove_dir(link).unwrap();
            assert!(folder::Folder::capture(Path::new(r"\\never-contact\share"), "2").is_err());
        }

        #[test]
        fn capture_compares_the_walk_to_the_actual_source_handle() {
            let scratch = Scratch::new();
            let (path, file, route) = scratch.source();
            assert_eq!(read(route.open().unwrap()), "source");
            let other = scratch.0.join("other.md");
            fs::write(&other, "other").unwrap();
            assert!(matches!(LocalRoute::capture(&other, &file), Err(LocalError::Refused(_))));
            assert_eq!(route.path(), path);
            assert!(route.charged() >= ROUTE_FIXED + route.path.capacity() as u64);
        }

        #[test]
        fn derived_routes_share_the_root_and_keep_files_deletable() {
            let scratch = Scratch::new();
            let (_, source, route) = scratch.source();
            let next = scratch.0.join("next.txt");
            fs::write(&next, "next").unwrap();
            let derived = route.resolve("./next.txt", &[]).unwrap();
            let clone = derived.try_clone().unwrap();
            let root = Arc::downgrade(&route.root);
            assert!(Arc::ptr_eq(&route.root, &derived.root));
            assert_eq!(derived.charged(), clone.charged());
            let opened = derived.open().unwrap();
            fs::remove_file(&next).expect("a local capability must preserve delete sharing");
            assert_eq!(read(opened), "next");
            drop(route);
            drop(derived);
            assert!(root.upgrade().is_some());
            drop(clone);
            assert!(root.upgrade().is_none(), "the final route must close the root");
            drop(source);
        }

        #[test]
        fn replacing_a_captured_source_ancestor_with_a_junction_stops_before_the_leaf() {
            let scratch = Scratch::new();
            let dir = scratch.0.join("docs");
            fs::create_dir(&dir).unwrap();
            let path = dir.join("source.md");
            fs::write(&path, "source").unwrap();
            fs::write(dir.join("next.txt"), "original").unwrap();
            let source = File::open(&path).unwrap();
            let route = LocalRoute::capture(&path, &source).unwrap().resolve("next.txt", &[]).unwrap();
            let outside = scratch.0.join("outside");
            fs::create_dir(&outside).unwrap();
            fs::write(outside.join("next.txt"), "must not read").unwrap();
            // Rust's Windows rename refuses an ancestor with an open child even with delete sharing. Move that
            // child out first, move its directory, then put the same open file back before installing the junction.
            let held = scratch.0.join("held-source.md");
            fs::rename(&path, &held).unwrap();
            let moved = scratch.0.join("old-docs");
            fs::rename(&dir, &moved).unwrap();
            fs::rename(&held, moved.join("source.md")).unwrap();
            junction(&dir, &outside);
            trace();
            assert!(route.open().is_err());
            let opens = trace();
            assert_eq!(opens.last().map(String::as_str), Some("docs"));
            assert!(!opens.iter().any(|name| name == "next.txt"));
            fs::remove_dir(&dir).unwrap();
        }

        #[test]
        fn final_file_reparse_is_refused_without_following_it() {
            let scratch = Scratch::new();
            let (_, _source, route) = scratch.source();
            let target = scratch.0.join("opaque.txt");
            fs::write(&target, "opaque").unwrap();
            // A private non-Microsoft GUID reparse tag needs no symlink privilege and names no target.
            let mut data = Vec::new();
            data.extend(0x0000_00A5u32.to_le_bytes());
            data.extend(0u16.to_le_bytes());
            data.extend(0u16.to_le_bytes());
            data.extend([0x17u8; 16]);
            set_reparse(&target, false, &data);
            trace();
            assert!(matches!(route.resolve("opaque.txt", &[]).unwrap().open(), Err(LocalError::Refused(_))));
            assert_eq!(trace().last().map(String::as_str), Some("opaque.txt"));
        }

        #[test]
        fn invalid_syntax_performs_no_native_walk_and_missing_or_directory_targets_fail() {
            let scratch = Scratch::new();
            let (_, _source, route) = scratch.source();
            trace();
            for target in [r"\\host\share\a", r"\\.\pipe\a", "Z:/other.txt", "a.txt:stream", "C:relative.txt"] {
                // Choose an actually different drive for this test even when %TEMP% is on Z:.
                let target = if target == "Z:/other.txt" && route.root.drive == b'Z' { "Y:/other.txt" } else { target };
                assert!(route.resolve(target, &[]).is_err(), "{target}");
            }
            assert!(trace().is_empty());
            assert!(matches!(route.resolve("missing.txt", &[]).unwrap().open(), Err(LocalError::Io(_))));
            fs::create_dir(scratch.0.join("directory")).unwrap();
            assert!(route.resolve("directory", &[]).unwrap().open().is_err());
        }
    }
}
