// Dayfolio's window on Linux. The Go program given as the first argument does the work; this one
// starts it with --shell and shows its page. See window.go for what the two expect of each other.
#include <fcntl.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <gtk/gtk.h>
#include <webkit2/webkit2.h>

#define EXIT_RESTART 75

static const char *engine, *state_dir, *icon;
static GtkWindow *window;
static WebKitWebView *view;
static GtkWindow *outline;  // the window that the page opened for its outline
static char *origin;  // set once the engine gave its address
static off_t log_start;
static char *log_path;
static guint answer_timer;  // nonzero while the page is asked whether it may close
static int question;        // number of the latest time it was asked
static gboolean closing, restart;
static int width = 1200, height = 820, maximized, outline_width = 460, outline_height = 720;

static int ask(GtkMessageType type, const char *title, const char *text, const char *keep, const char *leave) {
  GtkWidget *d = gtk_message_dialog_new(window, GTK_DIALOG_MODAL, type, GTK_BUTTONS_NONE, "%s", text);
  gtk_window_set_title(GTK_WINDOW(d), title);
  gtk_dialog_add_button(GTK_DIALOG(d), keep, GTK_RESPONSE_CANCEL);
  if (leave) gtk_dialog_add_button(GTK_DIALOG(d), leave, GTK_RESPONSE_ACCEPT);
  int answer = gtk_dialog_run(GTK_DIALOG(d));
  gtk_widget_destroy(d);
  return answer;
}

static void fail(const char *text) { ask(GTK_MESSAGE_ERROR, "Dayfolio 오류", text, "확인", NULL); }

// --- closing

static void answer(gboolean ready) {
  if (!answer_timer) return;
  g_source_remove(answer_timer);
  answer_timer = 0;
  if (ready || ask(GTK_MESSAGE_WARNING, "Dayfolio 확인", "저장하지 못한 내용이 있을 수 있습니다. 그래도 닫을까요?",
                   "계속 작성", "저장하지 않고 닫기") == GTK_RESPONSE_ACCEPT)
    gtk_widget_destroy(GTK_WIDGET(window));
  else
    closing = FALSE;
}

static gboolean no_answer(gpointer data) {
  answer(FALSE);
  return G_SOURCE_REMOVE;
}

static void page_answered(WebKitUserContentManager *m, WebKitJavascriptResult *r, gpointer data) {
  int number = jsc_value_to_int32(webkit_javascript_result_get_js_value(r));
  // The page may answer an earlier question after the user went on working.
  if (abs(number) == question) answer(number > 0);
}

static gboolean on_close(GtkWidget *w, GdkEvent *e, gpointer data) {
  if (!origin) return FALSE;  // no page, nothing to lose
  if (!closing) {
    closing = TRUE;
    question++;
    answer_timer = g_timeout_add_seconds(5, no_answer, NULL);
    // A script message instead of the script's result: older WebKitGTK cannot wait for a promise.
    char *script = g_strdup_printf(
        "(()=>{const say=v=>window.webkit.messageHandlers.close.postMessage(v?%d:-%d);"
        "window.readyToClose?window.readyToClose().then(v=>say(v===true),()=>say(false)):say(true)})()",
        question, question);
    webkit_web_view_run_javascript(view, script, NULL, NULL, NULL);
    g_free(script);
  }
  return TRUE;
}

// --- the engine

static void on_address(GObject *stream, GAsyncResult *r, gpointer data) {
  char *line = g_data_input_stream_read_line_finish(G_DATA_INPUT_STREAM(stream), r, NULL, NULL);
  if (!line) return;  // it failed; on_exit says why
  const char *path = strstr(line, "://") ? strchr(strstr(line, "://") + 3, '/') : NULL;
  if (path) {
    origin = g_strndup(line, path + 1 - line);
    webkit_web_view_load_uri(view, line);
  }
  g_free(line);
}

static void on_exit_engine(GObject *process, GAsyncResult *r, gpointer data) {
  GSubprocess *p = G_SUBPROCESS(process);
  g_subprocess_wait_finish(p, r, NULL);
  int code = g_subprocess_get_if_exited(p) ? g_subprocess_get_exit_status(p) : -1;
  if (code == 0) return;  // another running copy gave its address
  if (code == EXIT_RESTART) {
    restart = TRUE;
    g_application_quit(g_application_get_default());
    return;
  }
  char *log = NULL;
  gsize size = 0;
  g_file_get_contents(log_path, &log, &size, NULL);
  const char *said = log && size > (gsize)log_start ? log + log_start : "";
  if (strlen(said) > 2000) said = g_utf8_find_next_char(said + strlen(said) - 2000, NULL);
  gboolean started = origin != NULL;
  char *text = g_strdup_printf("%s\n\n%s", started ? "Dayfolio가 멈췄습니다. 입력 중이던 내용을 복사한 뒤 앱을 다시 실행하세요. 저장한 일지는 그대로 있습니다."
                                                   : "Dayfolio를 시작하지 못했습니다.", said);
  fail(text);
  g_free(text);
  g_free(log);
  // Keep the page of a stopped engine open so that typed text can still be copied.
  if (!started) g_application_quit(g_application_get_default());
}

static void start_engine(void) {
  // A file, not a pipe: an engine that keeps serving shared spaces outlives this window.
  log_path = g_build_filename(state_dir, "window.log", NULL);
  int log = open(log_path, O_WRONLY | O_CREAT | O_APPEND | O_CLOEXEC, 0600);
  log_start = lseek(log, 0, SEEK_END);
  GSubprocessLauncher *l = g_subprocess_launcher_new(G_SUBPROCESS_FLAGS_STDIN_PIPE | G_SUBPROCESS_FLAGS_STDOUT_PIPE);
  g_subprocess_launcher_take_stderr_fd(l, log);
  GError *error = NULL;
  // Never released: the engine takes the closing of its standard input as the window quitting.
  GSubprocess *p = g_subprocess_launcher_spawn(l, &error, engine, "--shell", NULL);
  g_object_unref(l);
  if (!p) {
    fail(error->message);
    g_clear_error(&error);
    g_application_quit(g_application_get_default());
    return;
  }
  GDataInputStream *out = g_data_input_stream_new(g_subprocess_get_stdout_pipe(p));
  g_data_input_stream_read_line_async(out, G_PRIORITY_DEFAULT, NULL, on_address, NULL);
  g_subprocess_wait_async(p, NULL, on_exit_engine, NULL);
}

// --- the page

// The window shows only the app. Links go to the system's browser through the engine.
static gboolean on_policy(WebKitWebView *v, WebKitPolicyDecision *d, WebKitPolicyDecisionType type, gpointer data) {
  if (type == WEBKIT_POLICY_DECISION_TYPE_RESPONSE) return FALSE;
  WebKitNavigationAction *a = webkit_navigation_policy_decision_get_navigation_action(WEBKIT_NAVIGATION_POLICY_DECISION(d));
  const char *uri = webkit_uri_request_get_uri(webkit_navigation_action_get_request(a));
  if (origin && g_str_has_prefix(uri, origin) &&
      (type == WEBKIT_POLICY_DECISION_TYPE_NAVIGATION_ACTION || g_str_has_suffix(uri, "/outline.html")))
    return FALSE;
  webkit_policy_decision_ignore(d);
  return TRUE;
}

static gboolean on_load_failed(WebKitWebView *v, WebKitLoadEvent event, const char *uri, GError *error, gpointer data) {
  // A navigation that on_policy refused is not a failure.
  if (g_error_matches(error, WEBKIT_NETWORK_ERROR, WEBKIT_NETWORK_ERROR_CANCELLED) ||
      g_error_matches(error, WEBKIT_POLICY_ERROR, WEBKIT_POLICY_ERROR_FRAME_LOAD_INTERRUPTED_BY_POLICY_CHANGE))
    return TRUE;
  fail(error->message);
  return TRUE;
}

static void on_crash(WebKitWebView *v, WebKitWebProcessTerminationReason reason, gpointer data) {
  if (outline) gtk_widget_destroy(GTK_WIDGET(outline));
  fail("화면이 예기치 않게 멈췄습니다. 다시 불러옵니다.");
  webkit_web_view_reload(v);
}

// WebKit holds window.print() back until the page stops loading, and the connection that reports
// changes never ends. So the page's print() is replaced and the dialog is opened here.
static void print_page(void) {
  WebKitPrintOperation *op = webkit_print_operation_new(view);
  webkit_print_operation_run_dialog(op, window);
  g_object_unref(op);
}

static void page_zoom(WebKitUserContentManager *m, WebKitJavascriptResult *r, gpointer data) {
  double zoom = jsc_value_to_double(webkit_javascript_result_get_js_value(r));
  webkit_web_view_set_zoom_level(view, zoom);
  if (outline) webkit_web_view_set_zoom_level(WEBKIT_WEB_VIEW(gtk_bin_get_child(GTK_BIN(outline))), zoom);
}

// --- the window for the outline, see outline.js. The page fills it, and it goes with the page.

static void on_title(WebKitWebView *v, GParamSpec *p, GtkWindow *w) { gtk_window_set_title(w, webkit_web_view_get_title(v)); }

static void on_outline_size(GtkWidget *w, GdkRectangle *r, gpointer data) {
  gtk_window_get_size(GTK_WINDOW(w), &outline_width, &outline_height);
}

static GtkWidget *on_create(WebKitWebView *v, WebKitNavigationAction *a, gpointer data) {
  outline = GTK_WINDOW(gtk_window_new(GTK_WINDOW_TOPLEVEL));
  g_object_add_weak_pointer(G_OBJECT(outline), (gpointer *)&outline);
  gtk_window_set_icon_from_file(outline, icon, NULL);
  gtk_window_set_default_size(outline, outline_width, outline_height);
  GtkWidget *page = webkit_web_view_new_with_related_view(v);
  webkit_web_view_set_zoom_level(WEBKIT_WEB_VIEW(page), webkit_web_view_get_zoom_level(v));
  g_signal_connect(page, "decide-policy", G_CALLBACK(on_policy), NULL);
  g_signal_connect(page, "notify::title", G_CALLBACK(on_title), outline);
  g_signal_connect_swapped(page, "ready-to-show", G_CALLBACK(gtk_widget_show_all), outline);
  g_signal_connect_swapped(page, "close", G_CALLBACK(gtk_widget_destroy), outline);
  g_signal_connect(outline, "size-allocate", G_CALLBACK(on_outline_size), NULL);
  gtk_container_add(GTK_CONTAINER(outline), page);
  return page;
}

static void page_raise(WebKitUserContentManager *m, WebKitJavascriptResult *r, gpointer data) {
  char *which = jsc_value_to_string(webkit_javascript_result_get_js_value(r));
  gtk_window_present(outline && !strcmp(which, "outline") ? outline : window);
  g_free(which);
}

// --- the window

static void on_size(GtkWidget *w, GdkRectangle *r, gpointer data) {
  maximized = gtk_window_is_maximized(window);
  if (!maximized) gtk_window_get_size(window, &width, &height);
}

static void size_file(gboolean save) {
  GKeyFile *k = g_key_file_new();
  char *path = g_build_filename(state_dir, "window.ini", NULL);
  if (save) {
    g_key_file_set_integer(k, "window", "width", width);
    g_key_file_set_integer(k, "window", "height", height);
    g_key_file_set_integer(k, "window", "maximized", maximized);
    g_key_file_set_integer(k, "outline", "width", outline_width);
    g_key_file_set_integer(k, "outline", "height", outline_height);
    g_key_file_save_to_file(k, path, NULL);
  } else if (g_key_file_load_from_file(k, path, G_KEY_FILE_NONE, NULL)) {
    int w = g_key_file_get_integer(k, "window", "width", NULL);
    int h = g_key_file_get_integer(k, "window", "height", NULL);
    if (w > 0 && h > 0) width = w, height = h;
    maximized = g_key_file_get_integer(k, "window", "maximized", NULL);
    w = g_key_file_get_integer(k, "outline", "width", NULL);
    h = g_key_file_get_integer(k, "outline", "height", NULL);
    if (w > 0 && h > 0) outline_width = w, outline_height = h;
  }
  g_free(path);
  g_key_file_free(k);
}

static void on_activate(GtkApplication *app, gpointer data) {
  if (window) {  // a second start
    gtk_window_present(window);
    return;
  }
  gdk_set_program_class("dayfolio");
  window = GTK_WINDOW(gtk_application_window_new(app));
  gtk_window_set_title(window, "Dayfolio");
  gtk_window_set_icon_from_file(window, icon, NULL);
  size_file(FALSE);
  gtk_window_set_default_size(window, width, height);
  if (maximized) gtk_window_maximize(window);

  // Nothing of the page has to survive a restart, so WebKit writes nothing to disk. Its sandbox is
  // off by default in this API, so Ubuntu 24.04's restriction on bubblewrap does not apply.
  WebKitWebContext *context = webkit_web_context_new_ephemeral();
  view = WEBKIT_WEB_VIEW(webkit_web_view_new_with_context(context));
  webkit_settings_set_user_agent_with_application_details(webkit_web_view_get_settings(view), "DayfolioApp", NULL);
  WebKitUserContentManager *content = webkit_web_view_get_user_content_manager(view);
  g_signal_connect(content, "script-message-received::close", G_CALLBACK(page_answered), NULL);
  webkit_user_content_manager_register_script_message_handler(content, "close");
  g_signal_connect(content, "script-message-received::print", G_CALLBACK(print_page), NULL);
  webkit_user_content_manager_register_script_message_handler(content, "print");
  g_signal_connect(content, "script-message-received::zoom", G_CALLBACK(page_zoom), NULL);
  webkit_user_content_manager_register_script_message_handler(content, "zoom");
  g_signal_connect(content, "script-message-received::raise", G_CALLBACK(page_raise), NULL);
  webkit_user_content_manager_register_script_message_handler(content, "raise");
  WebKitUserScript *script = webkit_user_script_new("window.print=()=>window.webkit.messageHandlers.print.postMessage(0)",
      WEBKIT_USER_CONTENT_INJECT_TOP_FRAME, WEBKIT_USER_SCRIPT_INJECT_AT_DOCUMENT_START, NULL, NULL);
  webkit_user_content_manager_add_script(content, script);
  webkit_user_script_unref(script);

  g_signal_connect(view, "create", G_CALLBACK(on_create), NULL);
  g_signal_connect(view, "decide-policy", G_CALLBACK(on_policy), NULL);
  g_signal_connect(view, "load-failed", G_CALLBACK(on_load_failed), NULL);
  g_signal_connect(view, "web-process-terminated", G_CALLBACK(on_crash), NULL);
  g_signal_connect(window, "delete-event", G_CALLBACK(on_close), NULL);
  g_signal_connect(window, "size-allocate", G_CALLBACK(on_size), NULL);

  gtk_container_add(GTK_CONTAINER(window), GTK_WIDGET(view));
  gtk_widget_show_all(GTK_WIDGET(window));
  gtk_widget_grab_focus(GTK_WIDGET(view));
  start_engine();
}

int main(int argc, char **argv) {
  // The Go program runs this first: it only gets here when every library is installed.
  if (argc == 2 && !strcmp(argv[1], "--check")) return 0;
  if (argc != 4) {
    g_printerr("usage: %s DAYFOLIO DATA_DIR ICON\n", argv[0]);
    return 2;
  }
  engine = argv[1], state_dir = argv[2], icon = argv[3];
  // The desktop matches the window to dayfolio.desktop by this name.
  g_set_prgname("dayfolio");
  // One window for each journal folder.
  char *id = g_strdup_printf("local.dayfolio.research.j%08x", g_str_hash(state_dir));
  GtkApplication *app = gtk_application_new(id, 0);
  g_signal_connect(app, "activate", G_CALLBACK(on_activate), NULL);
  int status = g_application_run(G_APPLICATION(app), 0, NULL);
  if (window) size_file(TRUE);
  if (restart) {
    // Replacing this process also releases the application id before the new window asks for it.
    execl(engine, engine, (char *)NULL);
    g_printerr("%s: %s\n", engine, g_strerror(errno));
    return 1;
  }
  return status;
}
