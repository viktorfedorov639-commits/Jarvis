// Пункт «Отправить на мой телефон (DeskPilot)» в новом контекстном меню Проводника Windows 11.
// IExplorerCommand — единственный способ попасть в верхнюю часть меню; подключается через пакет MSIX
// (AppxManifest.xml, расширение windows.fileExplorerContextMenus). По нажатию запускает рядом лежащий
// DeskPilot.exe с ключом --send-to-phone и путями выделенных файлов — дальше как у классического пункта.
#include <windows.h>
#include <shobjidl.h>
#include <shlwapi.h>
#include <string>
#include <vector>

// {0B76B496-D2BB-4578-8C8A-EC27CCAA2919}
static const CLSID CLSID_DeskPilotSend = {0x0B76B496, 0xD2BB, 0x4578, {0x8C, 0x8A, 0xEC, 0x27, 0xCC, 0xAA, 0x29, 0x19}};
static const wchar_t TITLE[] = L"Отправить на мой телефон (DeskPilot)";

static HMODULE g_module = nullptr;
static LONG g_objects = 0;
static LONG g_locks = 0;

// Папка, где лежит эта библиотека, — это папка установки DeskPilot (внешнее содержимое пакета).
static std::wstring ExePath() {
    wchar_t buf[MAX_PATH * 2];
    DWORD n = GetModuleFileNameW(g_module, buf, ARRAYSIZE(buf));
    std::wstring p(buf, n);
    size_t slash = p.find_last_of(L"\\/");
    return (slash == std::wstring::npos ? L"" : p.substr(0, slash + 1)) + L"DeskPilot.exe";
}

static HRESULT Dup(const std::wstring& s, LPWSTR* out) { return SHStrDupW(s.c_str(), out); }

// Пути файлов (папки не отправляем — их нельзя скачать на телефон одним файлом).
static std::vector<std::wstring> FilePaths(IShellItemArray* items) {
    std::vector<std::wstring> out;
    DWORD count = 0;
    if (!items || FAILED(items->GetCount(&count))) return out;
    for (DWORD i = 0; i < count; i++) {
        IShellItem* it = nullptr;
        if (FAILED(items->GetItemAt(i, &it))) continue;
        SFGAOF attrs = 0;
        it->GetAttributes(SFGAO_FOLDER | SFGAO_FILESYSTEM, &attrs);
        LPWSTR path = nullptr;
        if ((attrs & SFGAO_FILESYSTEM) && !(attrs & SFGAO_FOLDER) && SUCCEEDED(it->GetDisplayName(SIGDN_FILESYSPATH, &path)) && path) {
            out.emplace_back(path);
            CoTaskMemFree(path);
        }
        it->Release();
    }
    return out;
}

class SendCommand : public IExplorerCommand {
    LONG refs_ = 1;
public:
    SendCommand() { InterlockedIncrement(&g_objects); }
    virtual ~SendCommand() { InterlockedDecrement(&g_objects); }

    // IUnknown
    IFACEMETHODIMP QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (riid == IID_IUnknown || riid == __uuidof(IExplorerCommand)) {
            *ppv = static_cast<IExplorerCommand*>(this);
            AddRef();
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }
    IFACEMETHODIMP_(ULONG) AddRef() override { return InterlockedIncrement(&refs_); }
    IFACEMETHODIMP_(ULONG) Release() override {
        LONG r = InterlockedDecrement(&refs_);
        if (!r) delete this;
        return r;
    }

    // IExplorerCommand
    IFACEMETHODIMP GetTitle(IShellItemArray*, LPWSTR* name) override { return Dup(TITLE, name); }
    IFACEMETHODIMP GetIcon(IShellItemArray*, LPWSTR* icon) override { return Dup(ExePath() + L",0", icon); }
    IFACEMETHODIMP GetToolTip(IShellItemArray*, LPWSTR* tip) override { *tip = nullptr; return E_NOTIMPL; }
    IFACEMETHODIMP GetCanonicalName(GUID* guid) override { *guid = CLSID_DeskPilotSend; return S_OK; }
    IFACEMETHODIMP GetState(IShellItemArray*, BOOL, EXPCMDSTATE* state) override {
        // Новое меню Windows 11 не ждёт «медленной» проверки (E_PENDING скрывает пункт) — показываем всегда,
        // а папки просто пропускаются в Invoke.
        *state = ECS_ENABLED;
        return S_OK;
    }
    IFACEMETHODIMP Invoke(IShellItemArray* items, IBindCtx*) override {
        std::vector<std::wstring> files = FilePaths(items);
        if (files.empty()) return S_OK;
        std::wstring exe = ExePath();
        std::wstring cmd = L"\"" + exe + L"\" --send-to-phone";
        for (const auto& f : files) cmd += L" \"" + f + L"\"";
        STARTUPINFOW si = {sizeof(si)};
        PROCESS_INFORMATION pi = {};
        std::vector<wchar_t> buf(cmd.begin(), cmd.end());
        buf.push_back(0);
        if (!CreateProcessW(exe.c_str(), buf.data(), nullptr, nullptr, FALSE, 0, nullptr, nullptr, &si, &pi)) {
            return HRESULT_FROM_WIN32(GetLastError());
        }
        CloseHandle(pi.hThread);
        CloseHandle(pi.hProcess);
        return S_OK;
    }
    IFACEMETHODIMP GetFlags(EXPCMDFLAGS* flags) override { *flags = ECF_DEFAULT; return S_OK; }
    IFACEMETHODIMP EnumSubCommands(IEnumExplorerCommand** e) override { *e = nullptr; return E_NOTIMPL; }
};

class Factory : public IClassFactory {
public:
    IFACEMETHODIMP QueryInterface(REFIID riid, void** ppv) override {
        if (!ppv) return E_POINTER;
        if (riid == IID_IUnknown || riid == IID_IClassFactory) {
            *ppv = static_cast<IClassFactory*>(this);
            return S_OK;
        }
        *ppv = nullptr;
        return E_NOINTERFACE;
    }
    IFACEMETHODIMP_(ULONG) AddRef() override { return 2; }   // статический объект
    IFACEMETHODIMP_(ULONG) Release() override { return 1; }
    IFACEMETHODIMP CreateInstance(IUnknown* outer, REFIID riid, void** ppv) override {
        if (outer) return CLASS_E_NOAGGREGATION;
        SendCommand* c = new (std::nothrow) SendCommand();
        if (!c) return E_OUTOFMEMORY;
        HRESULT hr = c->QueryInterface(riid, ppv);
        c->Release();
        return hr;
    }
    IFACEMETHODIMP LockServer(BOOL lock) override {
        if (lock) InterlockedIncrement(&g_locks);
        else InterlockedDecrement(&g_locks);
        return S_OK;
    }
};

static Factory g_factory;

extern "C" BOOL WINAPI DllMain(HINSTANCE inst, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) {
        g_module = inst;
        DisableThreadLibraryCalls(inst);
    }
    return TRUE;
}

extern "C" __declspec(dllexport) HRESULT __stdcall DllGetClassObject(REFCLSID clsid, REFIID riid, void** ppv) {
    if (clsid != CLSID_DeskPilotSend) return CLASS_E_CLASSNOTAVAILABLE;
    return g_factory.QueryInterface(riid, ppv);
}

extern "C" __declspec(dllexport) HRESULT __stdcall DllCanUnloadNow() {
    return (g_objects == 0 && g_locks == 0) ? S_OK : S_FALSE;
}
