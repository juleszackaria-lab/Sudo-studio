import 'package:flutter_test/flutter_test.dart';
import 'package:bench_flutter/main.dart';
void main() {
  testWidgets('affiche Bonjour', (tester) async {
    await tester.pumpWidget(const App());
    expect(find.text('Bonjour'), findsOneWidget);
  });
}
